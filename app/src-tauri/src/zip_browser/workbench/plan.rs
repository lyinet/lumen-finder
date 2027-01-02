use super::*;
use std::collections::{HashMap, HashSet};

fn key(name: &str) -> String {
    lumen_core::nfc(name).to_lowercase()
}

fn leaf(name: &str) -> Result<()> {
    if name.contains('/') || name.trim().is_empty() || member_issue(name, 0, 0, 0, 0, 0).is_some() {
        return Err(Error::Unsafe);
    }
    Ok(())
}

#[derive(Default)]
struct Names {
    reserved: HashSet<String>,
    next: HashMap<String, usize>,
}
impl Names {
    fn choose(&mut self, dir: &File, name: &str, policy: Policy) -> Result<(String, &'static str)> {
        leaf(name)?;
        let folded = key(name);
        if !self.reserved.contains(&folded) && !destination::occupied(dir, name)? {
            self.reserved.insert(folded);
            return Ok((name.to_owned(), "ready"));
        }
        if policy == Policy::Skip {
            return Ok((name.to_owned(), "skipped"));
        }
        let (stem, extension) = match name.rfind('.') {
            Some(i) if i > 0 => name.split_at(i),
            _ => (name, ""),
        };
        let n = self.next.entry(folded).or_insert(2);
        while *n <= MAX_ENTRIES + 1 {
            let suffix = format!(" ({n}){extension}");
            *n += 1;
            let mut base = stem;
            while base.len() + suffix.len() > 255 {
                if base.is_empty() {
                    return Err(Error::Limit);
                }
                base = &base[..base.char_indices().next_back().unwrap().0];
            }
            let candidate = format!("{base}{suffix}");
            let k = key(&candidate);
            if !self.reserved.contains(&k) && !destination::occupied(dir, &candidate)? {
                self.reserved.insert(k);
                return Ok((candidate, "ready"));
            }
        }
        Err(Error::Exists)
    }
}

impl Batch {
    pub(super) fn prepare(
        &mut self,
        items: Vec<(i64, String)>,
        current: &impl Fn(i64, &str) -> bool,
    ) -> Result<()> {
        if items.is_empty() || items.len() > MAX_ENTRIES {
            return Err(Error::Limit);
        }
        let (dir, folder) = destination::open(&self.target)?;
        self.folder = folder;
        if self.operation == Operation::Pack {
            leaf(&self.name)?;
            if !self.name.to_ascii_lowercase().ends_with(".zip") || self.name.len() <= 4 {
                return Err(Error::Invalid);
            }
            if destination::occupied(&dir, &self.name)? {
                return Err(Error::Exists);
            }
            self.bytes = 22; // classic end of central directory without a comment
        } else {
            self.name.clear();
        }
        let mut names = Names::default();
        let mut entries_seen = 0;
        let mut total = 0;
        for (source, (id, path)) in items.into_iter().enumerate() {
            let p = Path::new(&path);
            if !p.is_absolute() || !current(id, &path) {
                return Err(Error::Unavailable);
            }
            let stamp = identity(p).ok_or(Error::Unavailable)?;
            let mut input = Source {
                id,
                path,
                stamp,
                central: 0,
            };
            if self.operation == Operation::Pack {
                let name = Path::new(&input.path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .ok_or(Error::Unsafe)?;
                leaf(name)?;
                if !names.reserved.insert(key(name)) {
                    return Err(Error::Exists);
                }
                let size = stamp.2;
                total += size;
                if size > MAX_MEMBER || total > MAX_ARCHIVE {
                    return Err(Error::Limit);
                }
                // Measure Deflate without creating a file. Store incompressible
                // or extremely repetitive data so our own reader accepts it.
                let mut encoder = flate2::write::DeflateEncoder::new(
                    std::io::sink(),
                    flate2::Compression::default(),
                );
                input.stream(&mut encoder)?;
                encoder.try_finish().map_err(|_| Error::Write)?;
                let compressed = encoder.total_out();
                let packed = if size > compressed * MAX_RATIO {
                    size
                } else {
                    compressed.min(size)
                };
                self.bytes += 30 + 46 + 2 * name.len() as u64 + packed;
                if self.bytes > MAX_ARCHIVE {
                    return Err(Error::Limit);
                }
                self.rows.push(Row {
                    source,
                    name: name.into(),
                    target: name.into(),
                    size,
                    packed,
                    status: "ready",
                    member: None,
                });
            } else {
                if !input.path.to_ascii_lowercase().ends_with(".zip") {
                    return Err(Error::Unsupported);
                }
                let mut file = input.open()?;
                let (central, entries) = directory(&file, stamp.2)?;
                input.central = central;
                entries_seen += entries.len();
                if entries_seen > MAX_ENTRIES {
                    return Err(Error::Limit);
                }
                for entry in entries {
                    match entry.issue {
                        Some(Error::Folder) if entry.size == 0 => continue,
                        Some(issue) => return Err(issue),
                        None => {}
                    }
                    // Validate the complete path and local header even for skipped leaves.
                    entry.input(&mut file, central)?;
                    let name = entry.name.rsplit('/').next().ok_or(Error::Unsafe)?;
                    let (target, status) = names.choose(&dir, name, self.policy)?;
                    if status != "skipped" {
                        self.bytes += entry.size;
                        if self.bytes > MAX_ARCHIVE {
                            return Err(Error::Limit);
                        }
                    }
                    self.rows.push(Row {
                        source,
                        name: entry.name.clone(),
                        target,
                        size: entry.size,
                        packed: entry.compressed,
                        status,
                        member: Some(entry),
                    });
                }
                input.unchanged()?;
            }
            self.sources.push(input);
        }
        self.open_folder()?;
        Ok(())
    }
}
