//! Snapshot a local tree without following links. A plan remembers every
//! existing parent, including directories that contain no regular files.
use super::{file_identity, folder, issue, Folder, Identity, Issue};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, DirBuilder};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const LIMIT: usize = 50_000;
pub(super) type Files = BTreeMap<PathBuf, Option<Identity>>;

pub(super) struct Tree {
    pub root: PathBuf,
    pub dirs: HashMap<PathBuf, Folder>,
    pub created: Vec<PathBuf>,
}

pub(super) fn roots(source: PathBuf, target: PathBuf) -> Result<(Tree, Tree), Issue> {
    let source = Tree::open(source)?;
    let target = Tree::open(target)?;
    if source.root.starts_with(&target.root)
        || target.root.starts_with(&source.root)
        || source.dirs[Path::new("")] == target.dirs[Path::new("")]
    {
        return Err("overlap");
    }
    Ok((source, target))
}

impl Tree {
    pub fn open(path: PathBuf) -> Result<Self, Issue> {
        if !path.is_absolute() || folder(&path).is_none() {
            return Err("invalidFolder");
        }
        let root = fs::canonicalize(path).map_err(issue)?;
        if root.to_str().is_none() {
            return Err("invalidFolder");
        }
        let id = folder(&root).ok_or("invalidFolder")?;
        Ok(Self {
            root,
            dirs: HashMap::from([(PathBuf::new(), id)]),
            created: vec![],
        })
    }

    pub fn scan(&mut self) -> Result<Files, Issue> {
        let mut todo = vec![PathBuf::new()];
        let mut files = Files::new();
        while let Some(parent) = todo.pop() {
            self.check(&parent)?;
            for entry in fs::read_dir(self.root.join(&parent)).map_err(issue)? {
                let entry = entry.map_err(issue)?;
                let name = entry.file_name();
                let name = name.to_str().ok_or("invalid")?;
                let rel = parent.join(name);
                let path = self.root.join(&rel);
                let meta = path.symlink_metadata().map_err(issue)?;
                if meta.is_dir() && !name.starts_with(".lumen-sync-") {
                    self.dirs
                        .insert(rel.clone(), folder(&path).ok_or("folderChanged")?);
                    todo.push(rel);
                } else {
                    files.insert(rel, file_identity(&meta));
                }
                if files.len() + self.dirs.len() > LIMIT {
                    return Err("limit");
                }
            }
        }
        Ok(files)
    }

    pub fn check(&self, dir: &Path) -> Result<(), Issue> {
        if fs::canonicalize(&self.root).ok().as_ref() != Some(&self.root) {
            return Err("folderChanged");
        }
        for rel in dir.ancestors() {
            if !self
                .dirs
                .get(rel)
                .is_some_and(|id| folder(&self.root.join(rel)) == Some(*id))
            {
                return Err("folderChanged");
            }
        }
        Ok(())
    }

    // Existing but unreviewed directories (including symlinks) are conflicts.
    pub fn ensure(&mut self, dir: &Path) -> Result<(), Issue> {
        let mut missing = vec![];
        for rel in dir.ancestors() {
            if self.dirs.contains_key(rel) {
                self.check(rel)?;
                break;
            }
            missing.push(rel);
        }
        for rel in missing.into_iter().rev() {
            let path = self.root.join(rel);
            DirBuilder::new().mode(0o700).create(&path).map_err(issue)?;
            self.dirs
                .insert(rel.to_owned(), folder(&path).ok_or("folderChanged")?);
            self.created.push(rel.to_owned());
        }
        self.check(dir)
    }
}

pub(super) fn private_dir(parent: &Path, prefix: &str) -> Result<Tree, Issue> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    loop {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = parent.join(format!("{prefix}{}-{n}", std::process::id()));
        match DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => return Tree::open(dir),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(issue(e)),
        }
    }
}
