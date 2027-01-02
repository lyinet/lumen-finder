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

pub mod cold_archive;
pub mod folder_sync;
pub mod journal;
mod metadata;
pub mod organize;
mod tree;

const HISTORY: usize = 20;
type Issue = &'static str;
type Folder = (u64, u64);

#[derive(Default)]
pub struct Transfers<R = ()> {
    revision: u64,
    pending: Option<Batch<R>>,
    pending_metadata: Option<(u64, Vec<crate::file_tags::metadata::Change>)>,
    pub history: VecDeque<Batch<R>>,
}

// Keep the rule snapshot native. Only the collection label, action mode
// and conflict policy are exposed in the shared operation history.
pub struct CollectionOrigin {
    pub id: String,
    pub name: Option<String>,
    pub policy: String,
    pub automatic: bool,
    pub target_stamp: String,
    pub rule: String,
}

// The rename verifier has a single undo slot. A newer success retires the
// permission to retry an older batch, not the outcome of its last attempt.
struct RenameResult {
    revision: u64,
    unrestored: usize,
}

pub struct Batch<R = ()> {
    rename: Option<RenameResult>,
    metadata: Vec<crate::file_tags::metadata::Change>,
    pub file_count: usize,
    pub collection: Option<CollectionOrigin>,
    pub repair: Option<R>,
    pub revision: u64,
    pub operation: &'static str,
    pub target: PathBuf,
    pub rows: Vec<Row>,
    pub at: u64,
    pub delayed: bool,
    pub lists_failed: bool,
    pub undo_attempted: bool,
    sync: Option<folder_sync::Recovery>,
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

impl<R> Batch<R> {
    pub fn recovery_path(&self) -> Option<&Path> {
        self.sync.as_ref().map(|r| r.vault.root.as_path())
    }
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

fn verified_input(from: &Path, expected: Identity) -> Result<(File, fs::Metadata), Issue> {
    let input = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(from)
        .map_err(issue)?;
    let src = input.metadata().map_err(issue)?;
    if file_identity(&src) != Some(expected) {
        return Err("changed");
    }
    Ok((input, src))
}

fn write_checked(
    from: &Path,
    expected: Identity,
    mut input: File,
    mut output: &File,
    preserve_time: bool,
) -> Result<fs::Metadata, Issue> {
    let bytes = io::copy(&mut input, &mut output).map_err(issue)?;
    if preserve_time {
        output
            .set_modified(input.metadata().and_then(|m| m.modified()).map_err(issue)?)
            .map_err(issue)?;
    }
    output.sync_all().map_err(issue)?;
    if bytes != expected.2 || identity(from) != Some(expected) {
        return Err("changed");
    }
    output.metadata().map_err(issue)
}

// Write into a private, exclusively created sibling. Publish only a complete
// copy, with the same no-replace primitive used for moves. A failed copy
// must never clean up a destination another writer created during the copy.
fn copy_new(from: &Path, to: &Path, expected: Identity, target: Folder) -> Result<Identity, Issue> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let (input, src) = verified_input(from, expected)?;
    let (temp, output) = loop {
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
        let written = write_checked(from, expected, input, &output, false)?;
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

// Collect only calls made by the native verifier. The next file must
// still be verified after each move, including after a partial failure.
#[derive(Default)]
pub struct TrashMoves {
    rows: Vec<Row>,
    changed: Vec<PathBuf>,
}

impl TrashMoves {
    pub fn duplicate(
        &mut self,
        path: &str,
        discard: impl FnOnce(&Path) -> Result<Option<PathBuf>, Issue>,
    ) -> Result<(), Issue> {
        let from = PathBuf::from(path);
        let source = identity(&from);
        // Only the reviewed path is available. Undo validates the written
        // file and both parents, and never uses the forward-only index ID.
        self.push(0, from, source, discard)
    }

    /// Each volume can have a different Trash. Only the system can report
    /// the actual destination (including any collision suffix).
    fn push(
        &mut self,
        id: i64,
        from: PathBuf,
        source: Option<Identity>,
        discard: impl FnOnce(&Path) -> Result<Option<PathBuf>, Issue>,
    ) -> Result<(), Issue> {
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
            self.changed.push(row.from.clone());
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
        self.rows.push(row);
        // A missing restore path does not mean the OS move failed.
        match result {
            Err("manualRestore") => Ok(()),
            other => other,
        }
    }
}

impl<R> Transfers<R> {
    pub fn is_move(&self, revision: u64, undo: bool) -> bool {
        let batch = if undo {
            self.history.iter().find(|b| b.revision == revision)
        } else {
            self.pending.as_ref().filter(|b| b.revision == revision)
        };
        batch.is_some_and(|b| matches!(b.operation, "move" | "organize"))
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
        self.preview_scoped(
            items, target, operation, policy, indexed, conflicts, key, None,
        )
    }

    pub fn pending_collection(&self, revision: u64) -> Option<&Batch<R>> {
        self.pending
            .as_ref()
            .filter(|b| b.revision == revision && b.collection.is_some())
    }

    pub fn preview_scoped(
        &mut self,
        items: Vec<(i64, String)>,
        target: String,
        operation: &str,
        policy: &str,
        indexed: impl Fn(i64, &str) -> bool,
        conflicts: impl Fn(&Path, &Path) -> bool,
        key: impl Fn(&Path) -> String,
        mut collection: Option<CollectionOrigin>,
    ) -> Result<&Batch<R>, Issue> {
        self.pending = None;
        if (items.is_empty() && collection.is_none())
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
        if let Some(origin) = &mut collection {
            let stamp = format!("{}:{}", destination.0, destination.1);
            if origin.automatic && origin.target_stamp != stamp {
                return Err("folderChanged");
            }
            origin.target_stamp = stamp;
        }
        let moving = operation == "move";
        let excluded = collection.as_ref().map(|_| PathBuf::from(key(&target)));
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
                // A collection can match its own output. Exclude the whole
                // destination subtree even for copy + keepBoth.
                if excluded
                    .as_ref()
                    .is_some_and(|dir| Path::new(&key(&row.from)).starts_with(dir))
                {
                    return Err("inTarget");
                }
                if !indexed(id, &path) {
                    return Err("missing");
                }
                let src = identity(&row.from).ok_or("missing")?;
                row.source = Some(src);
                row.parent = Some(folder(row.from.parent().unwrap()).ok_or("missing")?);
                if collection.is_some() && row.parent == Some(destination) {
                    return Err("inTarget");
                }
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
            rename: None,
            metadata: Vec::new(),
            file_count: rows.len(),
            collection,
            repair: None,
            revision: self.revision,
            operation: if moving { "move" } else { "copy" },
            target,
            rows,
            at: 0,
            delayed: false,
            lists_failed: false,
            undo_attempted: false,
            sync: None,
        }))
    }

    pub fn trash(
        &mut self,
        items: impl IntoIterator<Item = (i64, PathBuf, Option<Identity>)>,
        discard: impl Fn(&Path) -> Result<Option<PathBuf>, Issue>,
    ) -> (&mut Batch<R>, Vec<PathBuf>) {
        let mut moves = TrashMoves::default();
        for (id, from, source) in items {
            let _ = moves.push(id, from, source, &discard);
        }
        self.record_trash("trash", moves)
    }

    pub fn record_duplicates(
        &mut self,
        moves: TrashMoves,
    ) -> Option<(&mut Batch<R>, Vec<PathBuf>)> {
        // Stale revisions and groups rejected before any move must not
        // displace a real batch from the bounded undo history.
        (!moves.rows.is_empty()).then(|| self.record_trash("duplicates", moves))
    }

    fn record_trash(
        &mut self,
        operation: &'static str,
        moves: TrashMoves,
    ) -> (&mut Batch<R>, Vec<PathBuf>) {
        let TrashMoves { rows, changed } = moves;
        (self.record(operation, PathBuf::new(), rows), changed)
    }

    /// As with Copy, only verified new outputs are undoable. Archive members
    /// shown under "from" are labels and must never become move destinations.
    pub fn record_archive(
        &mut self,
        packing: bool,
        target: PathBuf,
        destination: Folder,
        outputs: Vec<(String, PathBuf, Issue, Option<Identity>)>,
    ) -> &mut Batch<R> {
        let rows = outputs
            .into_iter()
            .map(|(label, to, status, written)| Row {
                from: label.into(),
                to,
                status,
                undoable: written.is_some(),
                id: 0,
                source: None,
                parent: None,
                destination: Some(destination),
                written,
            })
            .collect();
        self.record(if packing { "pack" } else { "extract" }, target, rows)
    }

    pub fn record_rename(
        &mut self,
        revision: u64,
        undo: bool,
        outcomes: Vec<(PathBuf, PathBuf, Issue, bool)>,
    ) -> Option<&mut Batch<R>> {
        let rows: Vec<_> = outcomes
            .into_iter()
            .map(|(from, to, status, undoable)| Row {
                from,
                to,
                status,
                undoable,
                id: 0,
                source: None,
                parent: None,
                destination: None,
                written: None,
            })
            .collect();
        let result = RenameResult {
            revision,
            unrestored: rows.iter().filter(|row| row.undoable).count(),
        };
        if undo {
            let batch = self
                .history
                .iter_mut()
                .find(|b| b.rename.as_ref().is_some_and(|r| r.revision == revision))?;
            batch.rename = Some(result);
            batch.rows = rows;
            batch.undo_attempted = true;
            return Some(batch);
        }
        if result.unrestored > 0 {
            for previous in self.history.iter_mut().filter(|b| b.rename.is_some()) {
                for row in &mut previous.rows {
                    row.undoable = false;
                }
            }
        }
        let batch = self.record("rename", PathBuf::new(), rows);
        batch.rename = Some(result);
        Some(batch)
    }

    // Read-only reports share the log, never a pending move or undo.
    pub fn record_integrity(
        &mut self,
        operation: &'static str,
        name: String,
        results: Vec<(String, Issue)>,
    ) -> &Batch<R> {
        let rows = results
            .into_iter()
            .map(|(path, status)| Row {
                from: path.into(),
                to: PathBuf::new(),
                status,
                undoable: false,
                id: 0,
                source: None,
                parent: None,
                destination: None,
                written: None,
            })
            .collect();
        self.record(operation, name.into(), rows)
    }

    fn record(
        &mut self,
        operation: &'static str,
        target: PathBuf,
        rows: Vec<Row>,
    ) -> &mut Batch<R> {
        self.revision += 1;
        self.history.push_front(Batch {
            rename: None,
            metadata: Vec::new(),
            file_count: rows.len(),
            collection: None,
            repair: None,
            revision: self.revision,
            operation,
            target,
            rows,
            at: UNIX_EPOCH.elapsed().unwrap_or_default().as_secs(),
            delayed: false,
            lists_failed: false,
            undo_attempted: false,
            sync: None,
        });
        self.history.truncate(HISTORY);
        self.history.front_mut().unwrap()
    }

    // Keep native repair data in the same bounded log. Evicting a batch
    // drops its snapshot. It never participates in file-system transfers.
    pub fn record_repair(&mut self, paths: Vec<PathBuf>, snapshot: R) -> &Batch<R> {
        self.revision += 1;
        self.pending = None;
        self.history.push_front(Batch {
            rename: None,
            metadata: Vec::new(),
            file_count: paths.len(),
            collection: None,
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
            sync: None,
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
                !matches!(b.operation, "repair" | "rename" | "metadata")
                    && b.revision == revision
                    && (!undo || b.rows.iter().any(|r| r.undoable))
            })
            .ok_or("staleTransfer")?;
        self.pending = None;
        batch.undo_attempted = undo;
        let mut changed = Vec::new();
        let mut restored = HashMap::new();
        if let Some(sync) = &mut batch.sync {
            sync.undo(&mut batch.rows, &mut changed, &mut restored)?;
        } else {
            Self::apply_rows(
                batch,
                undo,
                indexed,
                conflicts,
                discard,
                &mut changed,
                &mut restored,
            );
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

    fn apply_rows(
        batch: &mut Batch<R>,
        undo: bool,
        indexed: impl Fn(i64, &str) -> bool,
        conflicts: impl Fn(&Path, &Path) -> bool,
        discard: impl Fn(&Path) -> Result<(), Issue>,
        changed: &mut Vec<PathBuf>,
        restored: &mut HashMap<PathBuf, (Identity, Identity)>,
    ) {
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
                let moving = !matches!(batch.operation, "copy" | "pack" | "extract");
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
                    if !matches!(batch.operation, "trash" | "duplicates") {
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
    }
}

// Rename without replacement, then check the moved inode. A racing
// replacement must never be adopted as an original or a reviewed copy.
fn relocate(from: &Path, to: &Path, expected: Identity) -> Result<Identity, Issue> {
    if identity(from) != Some(expected) {
        return Err("changed");
    }
    exclusive(from, to).map_err(issue)?;
    if let Some(id) = identity(to).filter(|id| content(*id) == content(expected)) {
        return Ok(id);
    }
    let _ = exclusive(to, from);
    Err("changed")
}

fn content(k: Identity) -> (u64, u64, u64, i64, i64) {
    (k.0, k.1, k.2, k.3, k.4)
}
