//! Move reviewed cold files on one volume. A durable local receipt binds a
//! manifest to the exact paths and identities produced by this installation.
mod indexed;
use super::tree::{roots, Tree};
use super::{folder, identity, issue, occupied, relocate, Folder, Identity, Issue};
use super::{Row, Transfers};
pub use indexed::IndexReview;
use lumen_core::Kind;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const PREFIX: &str = "Lumen-Cold-";
const MAX_JSON: u64 = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Preview {
        source: PathBuf,
        target: PathBuf,
        filters: Filters,
    },
    Commit {
        revision: u64,
    },
    Open {
        manifest: PathBuf,
    },
    Restore {
        revision: u64,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filters {
    days: u32,
    min_bytes: u64,
    max_bytes: Option<u64>,
    kind: Option<Kind>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    index_id: i64,
    relative: PathBuf,
    from: PathBuf,
    to: PathBuf,
    kind: Option<Kind>,
    size: u64,
    mtime: i64,
    status: String,
    original: Identity,
    stored: Option<Identity>,
    parent: Folder,
    stored_parent: Option<Folder>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    version: u8,
    created: u64,
    source: PathBuf,
    target: PathBuf,
    manifest: PathBuf,
    filters: Filters,
    rows: Vec<Entry>,
}

#[derive(Serialize)]
struct Report<'a> {
    revision: u64,
    state: Issue,
    #[serde(flatten)]
    plan: &'a Manifest,
}

impl Manifest {
    // Restore must re-read the persisted manifest and verify its receipt.
    // A generic transfer undo would bypass those checks.
    fn record<R>(&self, log: &mut Transfers<R>, restoring: bool) {
        let rows = self
            .rows
            .iter()
            .map(|entry| {
                let (from, to) = if restoring {
                    (&entry.to, &entry.from)
                } else {
                    (&entry.from, &entry.to)
                };
                let status = match entry.status.as_str() {
                    "archived" if !restoring => "done",
                    "restored" if restoring => "done",
                    "alreadyRestored" => "alreadyRestored",
                    "conflict" => "conflict",
                    "sameVolume" => "sameVolume",
                    "changed" => "changed",
                    "folderChanged" => "folderChanged",
                    "permission" => "permission",
                    _ => "failed",
                };
                Row {
                    from: from.clone(),
                    to: to.clone(),
                    status,
                    undoable: false,
                    id: entry.index_id,
                    source: None,
                    written: None,
                    parent: None,
                    destination: None,
                }
            })
            .collect();
        log.record(
            if restoring {
                "coldRestore"
            } else {
                "coldArchive"
            },
            self.manifest.clone(),
            rows,
        );
    }
}

enum Pending {
    Archive(Tree, Tree, Manifest),
    Restore(PathBuf),
}

#[derive(Default)]
pub struct Planner {
    revision: u64,
    pending: Option<Pending>,
}

impl Planner {
    pub fn run<R>(
        &mut self,
        request: Request,
        data: &Path,
        index: IndexReview<'_>,
        log: Option<&mut Transfers<R>>,
        changed: &mut Vec<PathBuf>,
        conflicts: impl Fn(&Path, &Path) -> bool,
    ) -> Result<serde_json::Value, Issue> {
        let data = fs::canonicalize(data).map_err(issue)?;
        let (state, mut plan) = match request {
            Request::Preview {
                source,
                target,
                filters,
            } => {
                self.pending = None;
                let (src, dst, plan) = preview(source, target, filters, &data, &index)?;
                self.revision += 1;
                let view = serde_json::json!(Report {
                    revision: self.revision,
                    state: "preview",
                    plan: &plan,
                });
                self.pending = Some(Pending::Archive(src, dst, plan));
                return Ok(view);
            }
            Request::Commit { revision } => {
                if self.revision != revision || !matches!(self.pending, Some(Pending::Archive(..)))
                {
                    return Err("stale");
                }
                let Some(Pending::Archive(src, dst, mut plan)) = self.pending.take() else {
                    unreachable!()
                };
                archive(&data, &src, dst, &mut plan, changed, &conflicts, &index)?;
                ("archived", plan)
            }
            Request::Open { manifest } => {
                self.pending = None;
                ("review", read_manifest(&data, &manifest)?)
            }
            Request::Restore { revision } => {
                let Some(Pending::Restore(path)) = &self.pending else {
                    return Err("stale");
                };
                if self.revision != revision {
                    return Err("stale");
                }
                let plan = read_manifest(&data, path)?;
                self.pending = None;
                ("restored", plan)
            }
        };
        if state != "archived" {
            for row in &mut plan.rows {
                if let Some(id) = row.stored {
                    row.status = restore(row, id, state == "restored", changed, &conflicts)
                        .unwrap_or_else(|e| e)
                        .to_string();
                }
            }
        }
        self.revision += 1;
        if matches!(state, "archived" | "restored") {
            if let Some(log) = log {
                plan.record(log, state == "restored");
            }
        }
        self.pending = Some(Pending::Restore(plan.manifest.clone()));
        Ok(serde_json::json!(Report {
            revision: self.revision,
            state,
            plan: &plan
        }))
    }
}

fn preview(
    source: PathBuf,
    target: PathBuf,
    filters: Filters,
    data: &Path,
    index: &IndexReview<'_>,
) -> Result<(Tree, Tree, Manifest), Issue> {
    if filters.days > 36500 || filters.max_bytes.is_some_and(|n| n < filters.min_bytes) {
        return Err("filtersInvalid");
    }
    let (mut src, dst) = roots(source, target)?;
    if src.root.starts_with(data) || dst.root.starts_with(data) {
        return Err("invalidFolder");
    }
    let device = dst.dirs[Path::new("")].0;
    if src.dirs[Path::new("")].0 != device {
        return Err("sameVolume");
    }
    let now = UNIX_EPOCH.elapsed().map_err(|_| "failed")?;
    let cutoff = (
        now.as_secs() as i64 - i64::from(filters.days) * 86400,
        i64::from(now.subsec_nanos()),
    );
    let target = dst.root.join(format!("{PREFIX}{}", now.as_nanos()));
    if occupied(&target)? {
        return Err("conflict");
    }
    let mut rows = vec![];
    for hit in index.candidates(&src.root, &filters, cutoff.0)? {
        let Ok(relative) = hit.path.strip_prefix(&src.root) else {
            continue;
        };
        if relative.as_os_str().is_empty()
            || hit.path.starts_with(data)
            || relative
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
            || relative.ancestors().skip(1).any(|p| {
                p.file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|s| s.starts_with(PREFIX) || s.starts_with(".lumen-sync-"))
            })
        {
            continue;
        }
        let parent = relative.parent().unwrap();
        let dir = src.root.join(parent);
        if fs::canonicalize(&dir).ok().as_deref() != Some(dir.as_path()) {
            continue;
        }
        let Some(original) = identity(&hit.path) else {
            continue;
        };
        if original.2 != hit.size
            || original.3 != hit.mtime
            || (original.3, original.4) > cutoff
            || !(index.current)(hit.id, hit.path.to_str().unwrap())
        {
            continue;
        }
        for part in parent.ancestors() {
            if !src.dirs.contains_key(part) {
                src.dirs.insert(
                    part.to_owned(),
                    folder(&src.root.join(part)).ok_or("folderChanged")?,
                );
            }
        }
        src.check(parent)?;
        let relative = relative.to_owned();
        let status = if original.0 == device {
            "ready"
        } else {
            "sameVolume"
        };
        rows.push(Entry {
            index_id: hit.id,
            from: src.root.join(&relative),
            to: target.join("files").join(&relative),
            parent: src.dirs[relative.parent().unwrap()],
            relative,
            kind: Some(hit.kind),
            size: original.2,
            mtime: original.3,
            status: status.into(),
            original,
            stored: None,
            stored_parent: None,
        });
    }
    let plan = Manifest {
        version: 1,
        created: now.as_secs(),
        source: src.root.clone(),
        manifest: target.join("manifest.json"),
        target,
        filters,
        rows,
    };
    Ok((src, dst, plan))
}

fn create(path: &Path) -> Result<File, Issue> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(issue)
}

fn save(path: &Path, mut file: File, bytes: &[u8]) -> Result<(), Issue> {
    // A different file may have taken the reserved path while the moves ran.
    let verify = |file: &File, size: u64| {
        let meta = file.metadata().map_err(|_| "storage")?;
        if meta.len() != size || super::file_identity(&meta) != identity(path) {
            return Err("storage");
        }
        Ok(())
    };
    verify(&file, 0)?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "storage")?;
    verify(&file, bytes.len() as u64)
}

fn receipt(data: &Path, manifest: &Path) -> Result<PathBuf, Issue> {
    let name = manifest
        .parent()
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
        .ok_or("invalidManifest")?;
    let id = name.strip_prefix(PREFIX).ok_or("invalidManifest")?;
    if manifest.file_name() != Some("manifest.json".as_ref())
        || id.is_empty()
        || !id.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("invalidManifest");
    }
    Ok(data.join(format!("cold-{id}.json")))
}

fn archive(
    data: &Path,
    source: &Tree,
    destination: Tree,
    plan: &mut Manifest,
    changed: &mut Vec<PathBuf>,
    conflicts: &impl Fn(&Path, &Path) -> bool,
    index: &IndexReview<'_>,
) -> Result<(), Issue> {
    if !plan.rows.iter().any(|r| r.status == "ready") {
        return Err("stale");
    }
    source.check(Path::new(""))?;
    destination.check(Path::new(""))?;
    let draft = serde_json::to_vec_pretty(&plan).map_err(|_| "storage")?;
    // Leave room for per-file identities and outcomes in the final report.
    if draft.len() as u64 + plan.rows.len() as u64 * 512 > MAX_JSON {
        return Err("limit");
    }
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&plan.target)
        .map_err(issue)?;
    let mut batch = Tree::open(plan.target.clone())?;
    // Persist the paths before any rename and reserve both final files.
    let draft_path = plan.target.join("plan.json");
    save(&draft_path, create(&draft_path)?, &draft)?;
    let file = create(&plan.manifest)?;
    let local_path = receipt(data, &plan.manifest)?;
    let local = create(&local_path)?;
    for row in plan.rows.iter_mut().filter(|r| r.status == "ready") {
        let result = (|| {
            source.check(row.relative.parent().unwrap())?;
            if identity(&row.from) != Some(row.original)
                || !(index.current)(row.index_id, row.from.to_str().unwrap())
            {
                return Err("changed");
            }
            if conflicts(&row.from, &row.to) {
                return Err("conflict");
            }
            let parent = Path::new("files").join(row.relative.parent().unwrap());
            batch.ensure(&parent)?;
            row.stored_parent = Some(batch.dirs[&parent]);
            row.stored = Some(relocate(&row.from, &row.to, row.original)?);
            changed.extend([row.from.clone(), row.to.clone()]);
            Ok(())
        })();
        row.status = result.err().unwrap_or("archived").into();
    }
    let bytes = serde_json::to_vec_pretty(&plan).map_err(|_| "storage")?;
    let saved = batch
        .check(Path::new(""))
        .and_then(|_| save(&local_path, local, &bytes))
        .and_then(|_| save(&plan.manifest, file, &bytes))
        .and_then(|_| read_manifest(data, &plan.manifest));
    if saved.is_err() {
        changed.clear();
        for row in &plan.rows {
            if let Some(id) = row.stored {
                if restore(row, id, true, &mut vec![], conflicts).is_err() {
                    changed.extend([row.from.clone(), row.to.clone()]);
                }
            }
        }
        return Err(if changed.is_empty() {
            "storage"
        } else {
            "partial"
        });
    }
    Ok(())
}

fn read_json(path: &Path) -> Result<Vec<u8>, Issue> {
    let invalid = |_| "invalidManifest";
    let mut bytes = vec![];
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(invalid)?;
    if !file.metadata().map_err(invalid)?.is_file() {
        return Err("invalidManifest");
    }
    file.take(MAX_JSON + 1)
        .read_to_end(&mut bytes)
        .map_err(invalid)?;
    if bytes.len() as u64 > MAX_JSON {
        return Err("invalidManifest");
    }
    Ok(bytes)
}

fn read_manifest(data: &Path, path: &Path) -> Result<Manifest, Issue> {
    let local = receipt(data, path)?;
    let bytes = read_json(&local)?;
    if bytes != read_json(path)? {
        return Err("invalidManifest");
    }
    let plan: Manifest = serde_json::from_slice(&bytes).map_err(|_| "invalidManifest")?;
    if plan.version != 1
        || plan.manifest != path
        || plan.target.join("manifest.json") != path
        || !plan.source.is_absolute()
        || !plan.target.is_absolute()
        || plan.source.starts_with(&plan.target)
        || plan.target.starts_with(&plan.source)
        || plan.rows.iter().any(|r| {
            r.relative.as_os_str().is_empty()
                || r.relative
                    .components()
                    .any(|c| !matches!(c, std::path::Component::Normal(_)))
                || r.from != plan.source.join(&r.relative)
                || r.to != plan.target.join("files").join(&r.relative)
        })
    {
        return Err("invalidManifest");
    }
    Ok(plan)
}

fn check_parent(path: &Path, expected: Option<Folder>) -> Result<(), Issue> {
    let dir = path.parent().ok_or("invalidManifest")?;
    if expected.is_none()
        || folder(dir) != expected
        || fs::canonicalize(dir).ok().as_deref() != Some(dir)
    {
        return Err("folderChanged");
    }
    Ok(())
}

fn restore(
    row: &Entry,
    expected: Identity,
    execute: bool,
    changed: &mut Vec<PathBuf>,
    conflicts: &impl Fn(&Path, &Path) -> bool,
) -> Result<Issue, Issue> {
    check_parent(&row.from, Some(row.parent))?;
    check_parent(&row.to, row.stored_parent)?;
    if !occupied(&row.to)?
        && identity(&row.from).is_some_and(|id| super::content(id) == super::content(expected))
    {
        return Ok(if execute {
            "alreadyRestored"
        } else {
            "restored"
        });
    }
    if identity(&row.to) != Some(expected) {
        return Err("changed");
    }
    if occupied(&row.from)? || conflicts(&row.to, &row.from) {
        return Err("conflict");
    }
    if !execute {
        return Ok("archived");
    }
    relocate(&row.to, &row.from, expected)?;
    changed.extend([row.to.clone(), row.from.clone()]);
    Ok("restored")
}

#[cfg(test)]
mod tests;
