//! A scoped rebuild is a reconciliation, never a reset of the whole index.
//! The review contains only typed actions and paths. Row versions and disk
//! identities stay here and are validated again inside one writer transaction.
use super::*;
use crate::config::PathFilter;
use crate::index::{get_meta_i64, FileBatch, NewFile};
use crate::version::stamp;
use crate::Config;
use std::collections::BTreeMap;

const SCOPE: &str = "repairScope";
const LIMIT: &str = "repairLimit";
const MAX_ROWS: usize = 50_000;

#[derive(Serialize)]
pub struct Summary {
    files: usize,
    skipped: usize,
    missing: usize,
    outdated: usize,
    unreadable: usize,
    duplicates: usize,
    orphans: usize,
}

impl From<&Report> for Summary {
    fn from(r: &Report) -> Self {
        Self {
            files: r.files,
            skipped: r.skipped,
            missing: r.missing.len(),
            outdated: r.outdated.len(),
            unreadable: r.unreadable.len(),
            duplicates: r.duplicates.len(),
            orphans: r.orphans.len(),
        }
    }
}

#[derive(Serialize)]
pub struct Plan {
    pub ticket: u64,
    scope: Option<PathBuf>,
    rows: Vec<Change>,
    #[serde(skip)]
    boundary: Option<Vec<u8>>,
}

#[derive(Serialize)]
struct Change {
    path: String,
    action: &'static str,
    #[serde(skip)]
    before: Option<Vec<Value>>,
    #[serde(skip)]
    disk: Option<Vec<u8>>,
}

fn current(conn: &Connection, path: &str) -> Outcome<Option<Vec<Value>>> {
    let id: Option<i64> = conn
        .prepare_cached("SELECT id FROM files WHERE path=?1")
        .and_then(|mut stmt| stmt.query_row([path], |r| r.get(0)).optional())
        .map_err(|_| FAILED)?;
    match id {
        Some(id) => record(conn, id).map_err(|_| FAILED),
        None => Ok(None),
    }
}

struct Scope {
    roots: Vec<PathBuf>,
    filter: PathFilter,
}
impl Scope {
    fn new(cfg: &Config) -> Outcome<Self> {
        if cfg.scope_needs_review {
            return Err(SCOPE);
        }
        let mut roots = cfg.effective_roots();
        let filter = cfg.filter_for(&roots);
        roots.extend(cfg.roots.iter().cloned());
        Ok(Self { roots, filter })
    }

    fn directory(&self, path: &Path) -> Outcome<Vec<u8>> {
        if !path.is_absolute()
            || path.to_str().is_none()
            || volume_offline(path)
            || path.components().any(|p| p == Component::ParentDir)
        {
            return Err(SCOPE);
        }
        let root = self
            .roots
            .iter()
            .filter(|r| path.starts_with(r))
            .max_by_key(|r| r.as_os_str().len())
            .ok_or(SCOPE)?;
        let mut dir = root.clone();
        let mut meta = dir.symlink_metadata().map_err(|_| SCOPE)?;
        if !meta.is_dir() || !readable(&dir, &meta) || self.filter.explicitly_excluded(&dir, true) {
            return Err(SCOPE);
        }
        for part in path.strip_prefix(root).unwrap().components() {
            dir.push(part);
            meta = dir.symlink_metadata().map_err(|_| SCOPE)?;
            if !meta.is_dir() || !self.filter.allow_dir(&dir) || !readable(&dir, &meta) {
                return Err(SCOPE);
            }
        }
        Ok(stamp(&meta))
    }

    fn included(&self, path: &Path) -> bool {
        self.filter.allow_path_chain(path, &self.roots)
            && !self.filter.explicitly_excluded(path, false)
    }

    fn file(&self, path: &Path, meta: &std::fs::Metadata) -> Option<NewFile> {
        if !self.filter.allow_path_chain(path, &self.roots) || !self.filter.keep_size(path, meta) {
            return None;
        }
        NewFile::from_path(path, self.filter.classify_file(path)?, meta)
    }

    fn collect(&self, scope: &Path) -> Outcome<BTreeMap<PathBuf, Vec<u8>>> {
        let mut disk = BTreeMap::new();
        let mut stack = vec![scope.to_owned()];
        while let Some(dir) = stack.pop() {
            self.directory(&dir)?;
            for entry in std::fs::read_dir(&dir).map_err(|_| SCOPE)? {
                let path = entry.map_err(|_| SCOPE)?.path();
                if path.to_str().is_none() || volume_offline(&path) {
                    continue;
                }
                let Ok(meta) = path.symlink_metadata() else {
                    continue;
                };
                if meta.is_dir() && self.filter.allow_dir(&path) && readable(&path, &meta) {
                    stack.push(path);
                } else if meta.is_file()
                    && !crate::index::is_cloud(&path, &meta)
                    && readable(&path, &meta)
                    && self.file(&path, &meta).is_some()
                {
                    disk.insert(path, stamp(&meta));
                }
                if disk.len() + stack.len() > MAX_ROWS {
                    return Err(LIMIT);
                }
            }
        }
        Ok(disk)
    }
}

impl Plan {
    fn push(
        &mut self,
        conn: &Connection,
        path: &str,
        action: &'static str,
        disk: Option<Vec<u8>>,
    ) -> Outcome<()> {
        if self.rows.len() >= MAX_ROWS {
            return Err(LIMIT);
        }
        let before = current(conn, path)?;
        let action = if action == "refresh" && before.is_none() {
            "add"
        } else {
            action
        };
        self.rows.push(Change {
            path: path.to_owned(),
            action,
            before,
            disk,
        });
        Ok(())
    }

    fn rebuild(&mut self, conn: &Connection, area: &Scope, scope: &Path) -> Outcome<()> {
        self.boundary = Some(area.directory(scope)?);
        let mut disk = area.collect(scope)?;
        // Filter the destination set before looking at aliases. Whether the
        // owner is cloud-only must never depend on SQLite's spelling order.
        let mut cloud = conn
            .prepare_cached("SELECT coalesce((SELECT cloud FROM files WHERE path=?1),0)")
            .map_err(|_| FAILED)?;
        let mut protected = Vec::new();
        for path in disk.keys() {
            if cloud
                .query_row([path.to_str().ok_or(SCOPE)?], |r| r.get::<_, bool>(0))
                .map_err(|_| FAILED)?
            {
                protected.push(path.clone());
            }
        }
        for path in protected {
            disk.remove(&path);
        }
        // Compare actual directory-entry spellings. Only drop a redundant
        // spelling when its canonical file will also be written in this plan.
        let mut stmt = conn
            .prepare("SELECT path,cloud FROM files ORDER BY path")
            .map_err(|_| FAILED)?;
        let mut rows = stmt.query([]).map_err(|_| FAILED)?;
        while let Some(row) = rows.next().map_err(|_| FAILED)? {
            let path: String = row.get(0).map_err(|_| FAILED)?;
            let p = Path::new(&path);
            if !p.starts_with(scope)
                || !area.included(p)
                || row.get::<_, bool>(1).map_err(|_| FAILED)?
            {
                continue;
            }
            if let Some((canonical, id)) = disk.get_key_value(p) {
                if canonical.as_os_str() != p.as_os_str() {
                    self.push(conn, &path, "alias", Some(id.clone()))?;
                }
            } else if matches!(probe(p, false, &area.roots), State::Missing) {
                self.push(conn, &path, "remove", None)?;
            }
        }
        for (path, id) in disk {
            let path = path.to_str().ok_or(SCOPE)?;
            self.push(conn, path, "refresh", Some(id))?;
        }
        Ok(())
    }
}

impl RepairReview {
    pub fn summary(&self, revision: u64) -> Outcome<&Summary> {
        if revision != self.revision {
            return Err(STALE);
        }
        self.summary.as_ref().ok_or(STALE)
    }

    pub fn preview(
        &mut self,
        index: &Index,
        cfg: &Config,
        revision: u64,
        scope: Option<PathBuf>,
    ) -> Outcome<&Plan> {
        self.summary(revision)?;
        self.plan = None;
        self.ticket += 1;
        let area = Scope::new(cfg)?;
        let mut conn = index.writer().map_err(|_| FAILED)?;
        let tx = conn.transaction().map_err(|_| FAILED)?;
        let mut plan = Plan {
            ticket: self.ticket,
            scope: scope.clone(),
            rows: Vec::new(),
            boundary: None,
        };
        if let Some(dir) = scope {
            plan.rebuild(&tx, &area, &dir)?;
        } else {
            for file in self.candidates.iter().chain(&self.missing_aliases) {
                if !area.included(Path::new(&file.path)) {
                    continue;
                }
                if !matches!(
                    probe(Path::new(&file.path), false, &area.roots),
                    State::Missing
                ) || current(&tx, &file.path)?.as_ref() != Some(&file.record)
                {
                    return Err(STALE);
                }
                plan.push(&tx, &file.path, "remove", None)?;
            }
            for path in &self.outdated {
                let p = Path::new(path);
                let State::Present(meta) = probe(p, false, &area.roots) else {
                    return Err(STALE);
                };
                let old = tx
                    .prepare_cached("SELECT size,mtime,stamp FROM files WHERE path=? AND cloud=0")
                    .and_then(|mut stmt| {
                        stmt.query_row([path], |r| {
                            Ok((r.get(0)?, r.get(1)?, r.get::<_, Option<Vec<u8>>>(2)?))
                        })
                    })
                    .map_err(|_| STALE)?;
                if area.file(p, &meta).is_some() && outdated(&meta, old.0, old.1, old.2.as_deref())
                {
                    plan.push(&tx, path, "refresh", Some(stamp(&meta)))?;
                }
            }
        }
        Ok(self.plan.insert(plan))
    }

    pub fn apply(&mut self, index: &Index, cfg: &Config, ticket: u64) -> Outcome<(usize, usize)> {
        if !self
            .plan
            .as_ref()
            .is_some_and(|p| p.ticket == ticket && !p.rows.is_empty())
        {
            return Err(STALE);
        }
        // A failed revalidation also consumes its ticket. A stale caller
        // cannot discard a more recent preview by sending the wrong ticket.
        let plan = self.plan.take().ok_or(STALE)?;
        let area = Scope::new(cfg)?;
        if let Some(scope) = &plan.scope {
            if Some(area.directory(scope)?) != plan.boundary {
                return Err(STALE);
            }
        }
        let mut conn = index.writer().map_err(|_| FAILED)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| FAILED)?;
        let generation = get_meta_i64(&tx, "scan_generation")
            .map_err(|_| FAILED)?
            .or(get_meta_i64(&tx, "generation").map_err(|_| FAILED)?)
            .unwrap_or(0);
        let mut writer = FileBatch::new(&tx, None).map_err(|_| FAILED)?;
        let (mut written, mut removed) = (0, 0);
        for row in &plan.rows {
            let p = Path::new(&row.path);
            if !area.included(p) || current(&tx, &row.path)? != row.before {
                return Err(STALE);
            }
            match (probe(p, false, &area.roots), &row.disk) {
                (State::Missing, None) if row.action == "remove" => {}
                (State::Present(meta), Some(id)) if stamp(&meta) == *id => {
                    let file = area.file(p, &meta).ok_or(STALE)?;
                    if row.action != "alias" {
                        writer
                            .upsert(&file, generation, Some(id))
                            .map_err(|_| FAILED)?;
                        written += 1;
                        continue;
                    }
                }
                _ => return Err(STALE),
            }
            if tx
                .execute("DELETE FROM files WHERE path=?1 AND cloud=0", [&row.path])
                .map_err(|_| FAILED)?
                != 1
            {
                return Err(STALE);
            }
            removed += 1;
        }
        writer.finish().map_err(|_| FAILED)?;
        undo::publish(&tx).map_err(|_| FAILED)?;
        tx.commit().map_err(|_| FAILED)?;
        index.forget_memos();
        self.summary = None;
        self.candidates.clear();
        self.missing_aliases.clear();
        self.outdated.clear();
        self.revision += 1;
        Ok((written, removed))
    }
}

#[cfg(test)]
mod tests;
