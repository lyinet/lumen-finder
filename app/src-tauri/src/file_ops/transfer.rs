//! Reviewed file transfers. Paths and fingerprints stay in the native log.
//! Execution accepts only the revision of a preview, never a new set of paths.
use super::{exclusive, file_identity, identity, Identity};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

const HISTORY: usize = 20;
type Issue = &'static str;
type Folder = (u64, u64);

#[derive(Default)]
pub struct Transfers<R = ()> {
    revision: u64,
    pending: Option<Batch<R>>,
    pub history: VecDeque<Batch<R>>,
}

pub struct Batch<R = ()> {
    pub repair: Option<R>,
    pub revision: u64,
    pub operation: &'static str,
    pub target: PathBuf,
    pub rows: Vec<Row>,
    pub at: u64,
    pub delayed: bool,
    pub lists_failed: bool,
    pub undo_attempted: bool,
}

pub struct Row {
    pub from: PathBuf,
    pub to: PathBuf,
    pub status: Issue,
    pub undoable: bool,
    id: i64,
    source: Option<Identity>,
    parent: Option<Folder>,
    destination: Option<Folder>,
    written: Option<Identity>,
}

fn folder(path: &Path) -> Option<Folder> {
    let m = path.symlink_metadata().ok()?;
    m.is_dir().then_some((m.dev(), m.ino()))
}

fn valid(path: &str) -> bool {
    !path.contains('\0')
        && path
            .strip_prefix('/')
            .is_some_and(|s| s.split('/').all(|part| !matches!(part, "" | "." | "..")))
}

fn issue(e: io::Error) -> Issue {
    match e.kind() {
        io::ErrorKind::AlreadyExists => "conflict",
        io::ErrorKind::NotFound => "missing",
        io::ErrorKind::PermissionDenied => "permission",
        io::ErrorKind::CrossesDevices => "crossDevice",
        _ => "failed",
    }
}

fn occupied(path: &Path) -> Result<bool, Issue> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true), // Includes broken links.
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(issue(e)),
    }
}

fn numbered(path: &Path, n: usize) -> PathBuf {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let ext = path
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    path.with_file_name(format!("{stem} ({n}){ext}"))
}

// Write into a private, exclusively created sibling. Publish only a complete
// copy, with the same no-replace primitive used for moves. A failed copy
// must never clean up a destination another writer created during the copy.
fn copy_new(from: &Path, to: &Path, expected: Identity, target: Folder) -> Result<Identity, Issue> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut input = File::open(from).map_err(issue)?;
    let src = input.metadata().map_err(issue)?;
    if file_identity(&src) != Some(expected) {
        return Err("changed");
    }
    let (temp, mut output) = loop {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let tmp = to.with_file_name(format!(".lumen-copy-{}-{n}", std::process::id()));
        if tmp == to {
            continue;
        }
        match OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(src.mode() & 0o777)
            .open(&tmp)
        {
            Ok(file) => break (tmp, file),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(issue(e)),
        }
    };
    let result = (|| {
        let bytes = io::copy(&mut input, &mut output).map_err(issue)?;
        output.sync_all().map_err(issue)?;
        if bytes != expected.2 || identity(from) != Some(expected) {
            return Err("changed");
        }
        let written = output.metadata().map_err(issue)?;
        if folder(to.parent().unwrap()) != Some(target)
            || identity(&temp) != file_identity(&written)
        {
            return Err("folderChanged");
        }
        exclusive(&temp, to).map_err(issue)?;
        Ok((written.dev(), written.ino()))
    })();
    if result.is_err() {
        if let Ok(m) = output.metadata() {
            if identity(&temp) == file_identity(&m) {
                let _ = fs::remove_file(&temp);
            }
        }
    }
    let (dev, ino) = result?;
    identity(to)
        .filter(|key| (key.0, key.1) == (dev, ino))
        .ok_or("changed")
}

impl<R> Transfers<R> {
    pub fn is_move(&self, revision: u64, undo: bool) -> bool {
        let batch = if undo {
            self.history.iter().find(|b| b.revision == revision)
        } else {
            self.pending.as_ref().filter(|b| b.revision == revision)
        };
        batch.is_some_and(|b| b.operation == "move")
    }

    pub fn preview(
        &mut self,
        items: Vec<(i64, String)>,
        target: String,
        operation: &str,
        policy: &str,
        indexed: impl Fn(i64, &str) -> bool,
        conflicts: impl Fn(&Path, &Path) -> bool,
        key: impl Fn(&Path) -> String,
    ) -> Result<&Batch<R>, Issue> {
        self.pending = None;
        if items.is_empty()
            || !matches!(policy, "skip" | "keepBoth")
            || !matches!(operation, "copy" | "move")
        {
            return Err("invalidTransfer");
        }
        if target != "/" && !valid(&target) {
            return Err("invalidFolder");
        }
        let target = PathBuf::from(target);
        let destination = folder(&target).ok_or("invalidFolder")?;
        let moving = operation == "move";
        let mut reserved = HashSet::new();
        let mut sources = HashSet::new();
        let mut rows = Vec::with_capacity(items.len());
        for (id, path) in items {
            let from = PathBuf::from(&path);
            let base = target.join(from.file_name().unwrap_or_default());
            let mut row = Row {
                id,
                from,
                to: base.clone(),
                status: "invalid",
                undoable: false,
                source: None,
                parent: None,
                destination: Some(destination),
                written: None,
            };
            let ready = (|| -> Result<(), Issue> {
                if !valid(&path) || !sources.insert(path.clone()) {
                    return Err("invalid");
                }
                if !indexed(id, &path) {
                    return Err("missing");
                }
                let src = identity(&row.from).ok_or("missing")?;
                row.source = Some(src);
                row.parent = Some(folder(row.from.parent().unwrap()).ok_or("missing")?);
                if moving && row.parent == Some(destination) {
                    return Err("same");
                }
                if moving && src.0 != destination.0 {
                    return Err("crossDevice");
                }
                for number in 1..=10_000 {
                    if number > 1 {
                        row.to = numbered(&base, number);
                    }
                    if row.to.file_name().unwrap().len() > 255 {
                        return Err("invalid");
                    }
                    let name = key(&row.to);
                    if !reserved.contains(&name)
                        && !occupied(&row.to)?
                        && !(moving && conflicts(&row.from, &row.to))
                    {
                        reserved.insert(name);
                        return Ok(());
                    }
                    if policy == "skip" {
                        break;
                    }
                }
                Err("conflict")
            })();
            row.status = ready.err().unwrap_or("ready");
            rows.push(row);
        }
        self.revision += 1;
        Ok(self.pending.insert(Batch {
            repair: None,
            revision: self.revision,
            operation: if moving { "move" } else { "copy" },
            target,
            rows,
            at: 0,
            delayed: false,
            lists_failed: false,
            undo_attempted: false,
        }))
    }

    /// Each volume can have a different Trash. Only the system can report
    /// the actual destination (including any collision suffix).
    pub fn trash(
        &mut self,
        items: impl IntoIterator<Item = (i64, PathBuf, Option<Identity>)>,
        discard: impl Fn(&Path) -> Result<Option<PathBuf>, Issue>,
    ) -> (&mut Batch<R>, Vec<PathBuf>) {
        let mut rows = Vec::new();
        let mut changed = Vec::new();
        for (id, from, source) in items {
            let parent = from.parent().and_then(folder);
            let mut row = Row {
                from,
                id,
                parent,
                source,
                to: PathBuf::new(),
                destination: None,
                status: "changed",
                undoable: false,
                written: None,
            };
            let result = (|| -> Result<(), Issue> {
                let expected = source.ok_or("changed")?;
                if parent.is_none()
                    || !row.from.to_str().is_some_and(valid)
                    || identity(&row.from) != Some(expected)
                {
                    return Err("changed");
                }
                let actual = discard(&row.from)?;
                changed.push(row.from.clone());
                // The system already moved the file. Never guess a name or
                // claim undo is possible if the result cannot be verified.
                row.to = actual.ok_or("manualRestore")?;
                row.destination = row.to.parent().and_then(folder);
                let written = identity(&row.to).ok_or("manualRestore")?;
                if row.destination.is_none()
                    || row.from == row.to
                    || content(written) != content(expected)
                {
                    return Err("manualRestore");
                }
                row.written = Some(written);
                row.undoable = true;
                Ok(())
            })();
            row.status = result.err().unwrap_or("done");
            rows.push(row);
        }
        self.revision += 1;
        self.history.push_front(Batch {
            repair: None,
            revision: self.revision,
            operation: "trash",
            target: PathBuf::new(),
            rows,
            at: UNIX_EPOCH.elapsed().unwrap_or_default().as_secs(),
            delayed: false,
            lists_failed: false,
            undo_attempted: false,
        });
        self.history.truncate(HISTORY);
        (self.history.front_mut().unwrap(), changed)
    }

    // Keep native repair data in the same bounded log. Evicting a batch
    // drops its snapshot. It never participates in file-system transfers.
    pub fn record_repair(&mut self, paths: Vec<PathBuf>, snapshot: R) -> &Batch<R> {
        self.revision += 1;
        self.pending = None;
        self.history.push_front(Batch {
            repair: Some(snapshot),
            revision: self.revision,
            operation: "repair",
            target: PathBuf::new(),
            rows: paths
                .into_iter()
                .map(|from| Row {
                    from,
                    to: PathBuf::new(),
                    status: "done",
                    undoable: true,
                    id: 0,
                    source: None,
                    parent: None,
                    destination: None,
                    written: None,
                })
                .collect(),
            at: UNIX_EPOCH.elapsed().unwrap_or_default().as_secs(),
            delayed: false,
            lists_failed: false,
            undo_attempted: false,
        });
        self.history.truncate(HISTORY);
        self.history.front().unwrap()
    }

    /// Undo uses only successful rows with a verifiable output. A conflicting
    /// restore remains retryable, while already restored rows stay untouched.
    pub fn commit(
        &mut self,
        revision: u64,
        undo: bool,
        indexed: impl Fn(i64, &str) -> bool,
        conflicts: impl Fn(&Path, &Path) -> bool,
        discard: impl Fn(&Path) -> Result<(), Issue>,
    ) -> Result<(&mut Batch<R>, Vec<PathBuf>), Issue> {
        if !undo {
            if !self.pending.as_ref().is_some_and(|b| {
                b.revision == revision && b.rows.iter().any(|r| r.status == "ready")
            }) {
                return Err("staleTransfer");
            }
            let mut batch = self.pending.take().unwrap();
            batch.at = UNIX_EPOCH.elapsed().unwrap_or_default().as_secs();
            self.history.push_front(batch);
            self.history.truncate(HISTORY);
        }
        let mut earlier = self.history.iter_mut();
        let batch = earlier
            .find(|b| {
                b.operation != "repair"
                    && b.revision == revision
                    && (!undo || b.rows.iter().any(|r| r.undoable))
            })
            .ok_or("staleTransfer")?;
        self.pending = None;
        batch.undo_attempted = undo;
        let mut changed = Vec::new();
        let mut restored = HashMap::new();
        for row in &mut batch.rows {
            if !(if undo {
                row.undoable
            } else {
                row.status == "ready"
            }) {
                continue;
            }
            let result = (|| -> Result<(), Issue> {
                let destination = row.destination.ok_or("folderChanged")?;
                if row.to.parent().and_then(folder) != Some(destination) {
                    return Err("folderChanged");
                }
                let moving = batch.operation != "copy";
                if (moving || !undo) && folder(row.from.parent().unwrap()) != row.parent {
                    return Err("folderChanged");
                }
                let (from, to, expected) = if undo {
                    (&row.to, &row.from, row.written)
                } else {
                    (&row.from, &row.to, row.source)
                };
                let expected = expected.ok_or("changed")?;
                if identity(from) != Some(expected) {
                    return Err("changed");
                }
                if !undo && !indexed(row.id, from.to_str().unwrap()) {
                    return Err("missing");
                }
                if moving {
                    if conflicts(from, to) {
                        return Err("conflict");
                    }
                    exclusive(from, to).map_err(issue)?;
                    if batch.operation != "trash" {
                        changed.push(from.clone());
                    }
                    changed.push(to.clone());
                    if undo {
                        // A rename changes ctime. Bridge only our two verified
                        // renames of the same inode, size and modification time.
                        if let (Some(old), Some(now)) = (row.source, identity(to)) {
                            if content(old) == content(expected)
                                && content(expected) == content(now)
                            {
                                restored.insert(to.clone(), (old, now));
                            }
                        }
                    } else {
                        row.written =
                            identity(to).filter(|key| (key.0, key.1) == (expected.0, expected.1));
                        if row.written.is_none() {
                            return Err("changed");
                        }
                    }
                } else if undo {
                    discard(from)?;
                    changed.push(from.clone());
                } else {
                    if occupied(to)? {
                        return Err("conflict");
                    }
                    row.written = Some(copy_new(from, to, expected, destination)?);
                    changed.push(to.clone());
                }
                row.undoable = !undo;
                Ok(())
            })();
            row.status = result
                .err()
                .unwrap_or(if undo { "restored" } else { "done" });
        }
        if !restored.is_empty() {
            for row in earlier.flat_map(|b| &mut b.rows).filter(|r| r.undoable) {
                // Match the full pre-move identity, including ctime. Never
                // adopt an edit or replacement made before the later move.
                if let Some(&(old, now)) = restored.get(&row.to) {
                    if row.written == Some(old) {
                        row.written = Some(now);
                    }
                }
            }
        }
        Ok((batch, changed))
    }
}

fn content(k: Identity) -> (u64, u64, u64, i64, i64) {
    (k.0, k.1, k.2, k.3, k.4)
}
