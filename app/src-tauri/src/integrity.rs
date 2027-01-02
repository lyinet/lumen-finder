//! A manifest is an immutable baseline. Only a saved ID can start verification.
//! Never traverse imported paths on import, or treat a partial scan as success.
use crate::file_ops::{file_identity, identity};
use crate::recent_download::{self, Format};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs::{self, Metadata, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[cfg(test)]
mod tests;

const MAX_FILES: usize = 10_000;
const MAX_JSON: usize = 4 * 1024 * 1024;
const MAX_STORE: usize = 16 * 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;
type Rows = Vec<(String, &'static str)>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Open {
        id: Option<String>,
    },
    Create {
        name: String,
        items: Vec<(i64, String)>,
        folder: Option<String>,
    },
    Import {
        json: String,
    },
    Export {
        id: String,
    },
    Verify {
        id: String,
    },
    Delete {
        id: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    path: String,
    sha256: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u8,
    algorithm: String,
    name: String,
    folder: Option<String>,
    files: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    id: String,
    manifest: Manifest,
}

pub struct Activity {
    pub operation: &'static str,
    pub name: String,
    pub rows: Rows,
}

fn valid_path(path: &str) -> bool {
    path.len() <= 4096
        && !path.contains('\0')
        && path
            .strip_prefix('/')
            .is_some_and(|s| s.split('/').all(|part| !matches!(part, "" | "." | "..")))
}

fn validate(m: &Manifest) -> Result<()> {
    if m.version != 1
        || m.algorithm != "SHA-256"
        || m.name.trim().is_empty()
        || m.name.chars().count() > 100
        || m.name.chars().any(char::is_control)
        || m.folder.as_ref().is_some_and(|p| !valid_path(p))
        || (m.folder.is_none() && m.files.is_empty())
    {
        return Err("invalid");
    }
    if m.files.len() > MAX_FILES {
        return Err("limit");
    }
    let mut seen = BTreeSet::new();
    for file in &m.files {
        if !valid_path(&file.path)
            || !seen.insert(&file.path)
            || m.folder
                .as_ref()
                .is_some_and(|root| file.path == *root || !Path::new(&file.path).starts_with(root))
            || file.sha256.len() != 64
            || !file.sha256.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err("invalid");
        }
    }
    Ok(())
}

// Check the parent chain before accessing an explicit root. A missing root
// has different semantics from a permission error or an unmounted drive.
fn inspect(path: &Path) -> Result<Option<Metadata>> {
    let mut current = std::path::PathBuf::new();
    for part in path.components() {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.is_symlink() => return Err("unavailable"),
            Ok(meta) if current == path => return Ok(Some(meta)),
            Ok(meta) if !meta.is_dir() => return Ok(None),
            Ok(_) => (),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("unavailable"),
        }
    }
    Err("invalid")
}

// The index can lag writes and omit new children. Walk regular files directly,
// without following directory symlinks or reading the application's own store.
fn walk(
    root: &str,
    data: &Path,
    available: &impl Fn(&Path, &Metadata) -> bool,
) -> Result<BTreeSet<String>> {
    let mut files = BTreeSet::new();
    let root = Path::new(root);
    if root.starts_with(data) {
        return Err("unavailable");
    }
    let mut dirs = vec![root.to_owned()];
    while let Some(dir) = dirs.pop() {
        let meta = fs::symlink_metadata(&dir).map_err(|_| "unavailable")?;
        if !meta.is_dir() || !available(&dir, &meta) {
            return Err("unavailable");
        }
        for entry in fs::read_dir(&dir).map_err(|_| "unavailable")? {
            let entry = entry.map_err(|_| "unavailable")?;
            let path = entry.path();
            if path == data {
                continue;
            }
            let kind = entry.file_type().map_err(|_| "unavailable")?;
            if kind.is_dir() {
                dirs.push(path);
            } else if kind.is_file() {
                let name = path
                    .into_os_string()
                    .into_string()
                    .map_err(|_| "unavailable")?;
                if !valid_path(&name) {
                    return Err("unavailable");
                }
                files.insert(name);
                if files.len() > MAX_FILES {
                    return Err("limit");
                }
            }
        }
    }
    Ok(files)
}

fn hash(path: &Path, available: &impl Fn(&Path, &Metadata) -> bool) -> Result<String> {
    let meta = inspect(path)?.ok_or("unavailable")?;
    let before = file_identity(&meta).ok_or("unavailable")?;
    if !available(path, &meta) {
        return Err("unavailable");
    }
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "unavailable")?;
    let stamp = |f: &fs::File| f.metadata().ok().as_ref().and_then(file_identity);
    if stamp(&file) != Some(before) {
        return Err("unavailable");
    }
    let mut digest = Sha256::new();
    let bytes = std::io::copy(&mut file, &mut digest).map_err(|_| "unavailable")?;
    if bytes != before.2 || stamp(&file) != Some(before) || identity(path) != Some(before) {
        return Err("unavailable");
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn verify(
    m: &Manifest,
    data: &Path,
    offline: &impl Fn(&Path) -> bool,
    available: &impl Fn(&Path, &Metadata) -> bool,
) -> Result<Rows> {
    let mut scanned = if let Some(root) = &m.folder {
        let path = Path::new(root);
        if offline(path) {
            return Err("unavailable");
        }
        Some(match inspect(path)? {
            Some(meta) if meta.is_dir() => walk(root, data, available)?,
            // An empty baseline has no missing rows to signal loss of the root.
            _ if m.files.is_empty() => return Err("unavailable"),
            _ => BTreeSet::new(),
        })
    } else {
        None
    };
    let mut rows = Vec::new();
    for entry in &m.files {
        let path = Path::new(&entry.path);
        let present = if let Some(files) = &mut scanned {
            files.remove(&entry.path)
        } else {
            if path.starts_with(data) || offline(path) {
                return Err("unavailable");
            }
            inspect(path)?.is_some_and(|meta| meta.is_file())
        };
        let status = if !present {
            // A drive can disappear between the first probe and the lookup.
            // Individual selections may span more than one volume.
            if scanned.is_none() && offline(path) {
                return Err("unavailable");
            }
            "missing"
        } else if hash(path, available)?.eq_ignore_ascii_case(&entry.sha256) {
            "intact"
        } else {
            "damaged"
        };
        rows.push((entry.path.clone(), status));
    }
    if let (Some(root), Some(extra)) = (&m.folder, scanned) {
        // Recheck the folder once before publishing any rows to the log.
        if offline(Path::new(root)) {
            return Err("unavailable");
        }
        rows.extend(extra.into_iter().map(|p| (p, "added")));
    }
    Ok(rows)
}

fn load(path: &Path) -> Result<Vec<Saved>> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("storage"),
    };
    let mut raw = Vec::new();
    file.take(MAX_STORE as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|_| "storage")?;
    if raw.len() > MAX_STORE {
        return Err("storage");
    }
    let entries: Vec<Saved> = serde_json::from_slice(&raw).map_err(|_| "storage")?;
    for saved in &entries {
        validate(&saved.manifest).map_err(|_| "storage")?;
    }
    Ok(entries)
}

fn persist(path: &Path, entries: &[Saved]) -> Result<()> {
    let bytes = serde_json::to_vec(entries).map_err(|_| "storage")?;
    if bytes.len() > MAX_STORE {
        return Err("limit");
    }
    let tmp = path.with_extension(format!("{}.tmp", nonce()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|_| "storage")?;
    if file
        .write_all(&bytes)
        .and_then(|_| file.sync_all())
        .and_then(|_| fs::rename(&tmp, path))
        .is_err()
    {
        let _ = fs::remove_file(tmp);
        return Err("storage");
    }
    Ok(())
}

fn nonce() -> String {
    UNIX_EPOCH
        .elapsed()
        .unwrap_or_default()
        .as_nanos()
        .to_string()
}

fn activity(operation: &'static str, m: &Manifest) -> Activity {
    let rows = if let Some(root) = &m.folder {
        vec![(root.clone(), "done")]
    } else {
        m.files.iter().map(|f| (f.path.clone(), "done")).collect()
    };
    Activity {
        operation,
        name: m.name.clone(),
        rows,
    }
}

// The caller serializes store changes across windows. Disk access and hashing
// must run off the main thread without holding the transfer/undo log lock.
pub fn run(
    data: &Path,
    request: Request,
    indexed: impl Fn(i64, &str) -> bool,
    offline: impl Fn(&Path) -> bool,
    available: impl Fn(&Path, &Metadata) -> bool,
    downloads: impl FnOnce() -> Result<std::path::PathBuf>,
) -> Result<(Value, Option<Activity>)> {
    let path = data.join("integrity.json");
    let mut entries = load(&path)?;
    let mut log = None;
    let mut download = None;
    let mut selected = 0;
    let find = |id: &str| entries.iter().position(|s| s.id == id).ok_or("stale");
    let new = match request {
        Request::Open { id } => {
            if let Some(id) = id {
                selected = find(&id)?;
            }
            None
        }
        Request::Create {
            name,
            items,
            folder,
        } => {
            let paths = if let Some(root) = &folder {
                if !items.is_empty() || !valid_path(root) {
                    return Err("invalid");
                }
                let p = Path::new(root);
                if offline(p) || !inspect(p)?.is_some_and(|m| m.is_dir()) {
                    return Err("unavailable");
                }
                walk(root, data, &available)?
            } else {
                if items.is_empty() {
                    return Err("invalid");
                }
                if items.len() > MAX_FILES {
                    return Err("limit");
                }
                let mut paths = BTreeSet::new();
                for (id, p) in items {
                    if !valid_path(&p)
                        || Path::new(&p).starts_with(data)
                        || offline(Path::new(&p))
                        || !indexed(id, &p)
                        || !paths.insert(p)
                    {
                        return Err("unavailable");
                    }
                }
                paths
            };
            let mut m = Manifest {
                version: 1,
                algorithm: "SHA-256".into(),
                name: name.trim().to_owned(),
                folder,
                files: Vec::new(),
            };
            for path in paths {
                m.files.push(Entry {
                    sha256: hash(Path::new(&path), &available)?,
                    path,
                });
            }
            Some(("integrityCreate", m))
        }
        Request::Import { json } => {
            if json.len() > MAX_JSON {
                return Err("limit");
            }
            Some((
                "integrityImport",
                serde_json::from_str(&json).map_err(|_| "invalid")?,
            ))
        }
        Request::Verify { id } => {
            selected = find(&id)?;
            let m = &entries[selected].manifest;
            let rows = verify(m, data, &offline, &available)?;
            log = Some(Activity {
                operation: "integrityVerify",
                name: m.name.clone(),
                rows,
            });
            None
        }
        Request::Export { id } => {
            selected = find(&id)?;
            let m = &entries[selected].manifest;
            let raw = serde_json::to_string(m).map_err(|_| "storage")?;
            download = Some(
                recent_download::save(&downloads()?, &raw, Format::Integrity)
                    .map_err(|_| "storage")?,
            );
            log = Some(activity("integrityExport", m));
            None
        }
        Request::Delete { id } => {
            let index = find(&id)?;
            log = Some(activity("integrityDelete", &entries.remove(index).manifest));
            persist(&path, &entries)?;
            None
        }
    };
    if let Some((operation, m)) = new {
        validate(&m)?;
        if serde_json::to_vec(&m).map_err(|_| "invalid")?.len() > MAX_JSON {
            return Err("limit");
        }
        log = Some(activity(operation, &m));
        entries.insert(
            0,
            Saved {
                id: nonce(),
                manifest: m,
            },
        );
        persist(&path, &entries)?;
    }
    let list: Vec<_> = entries
        .iter()
        .map(|s| {
            json!({
                "id": s.id, "name": s.manifest.name, "count": s.manifest.files.len()
            })
        })
        .collect();
    let report = log
        .as_ref()
        .filter(|l| l.operation == "integrityVerify")
        .map(|l| &l.rows);
    let reply = json!({ "list": list, "current": entries.get(selected), "report": report, "download": download });
    Ok((reply, log))
}
