//! Reviewed batches. Keep input identities, output identities and ZIP offsets
//! native. Commit/undo accept a revision only, never caller-supplied paths.
use super::{
    destination, directory, member_issue, Entry, Error, Result, MAX_ARCHIVE, MAX_ENTRIES,
    MAX_MEMBER, MAX_RATIO,
};
use crate::file_ops::transfer;
use crate::file_ops::{file_identity, identity, Identity};
use serde::{Deserialize, Serialize};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

mod plan;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Pack,
    Extract,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Policy {
    Skip,
    Rename,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum Request {
    Preview {
        items: Vec<(i64, String)>,
        target: PathBuf,
        operation: Operation,
        name: String,
        policy: Policy,
    },
    Commit {
        revision: u64,
    },
}

#[derive(Serialize)]
struct Source {
    path: String,
    #[serde(skip)]
    id: i64,
    #[serde(skip)]
    stamp: Identity,
    #[serde(skip)]
    central: u64,
}

impl Source {
    fn open(&self) -> Result<File> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&self.path)
            .map_err(|_| Error::Unavailable)?;
        if file_identity(&file.metadata().map_err(|_| Error::Unavailable)?) != Some(self.stamp) {
            return Err(Error::Changed);
        }
        Ok(file)
    }

    fn unchanged(&self) -> Result<()> {
        if identity(Path::new(&self.path)) == Some(self.stamp) {
            Ok(())
        } else {
            Err(Error::Changed)
        }
    }

    fn stream(&self, out: &mut impl Write) -> Result<()> {
        let mut file = self.open()?.take(self.stamp.2 + 1);
        let mut buffer = [0; 32768];
        let mut total = 0;
        loop {
            let n = file.read(&mut buffer).map_err(|_| Error::Unavailable)?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > self.stamp.2 {
                return Err(Error::Changed);
            }
            out.write_all(&buffer[..n]).map_err(|_| Error::Write)?;
        }
        if total != self.stamp.2 {
            return Err(Error::Changed);
        }
        self.unchanged()
    }
}

#[derive(Serialize)]
struct Row {
    source: usize,
    name: String,
    target: String,
    size: u64,
    packed: u64,
    status: &'static str,
    #[serde(skip)]
    member: Option<Entry>,
}

struct Output {
    index: usize,
    stamp: Identity,
}

#[derive(Serialize)]
pub struct Batch {
    revision: u64,
    operation: Operation,
    policy: Policy,
    target: PathBuf,
    name: String,
    sources: Vec<Source>,
    rows: Vec<Row>,
    bytes: u64,
    state: &'static str,
    error: Option<Error>,
    #[serde(skip)]
    folder: (u64, u64),
    #[serde(skip)]
    created: Vec<Output>,
}

impl Batch {
    fn open_folder(&self) -> Result<File> {
        let (dir, stamp) = destination::open(&self.target)?;
        if stamp != self.folder {
            return Err(Error::Changed);
        }
        Ok(dir)
    }

    fn leaf(&self, index: usize) -> &str {
        if self.operation == Operation::Pack {
            &self.name
        } else {
            &self.rows[index].target
        }
    }

    fn status(&mut self, index: usize, status: &'static str) {
        match self.operation {
            Operation::Pack => self.rows.iter_mut().for_each(|r| r.status = status),
            Operation::Extract => self.rows[index].status = status,
        }
    }

    fn write_archive(&self, out: &mut File) -> Result<()> {
        let mut zip = ZipWriter::new(&mut *out);
        for row in &self.rows {
            let method = if row.packed < row.size {
                CompressionMethod::Deflated
            } else {
                CompressionMethod::Stored
            };
            let options = SimpleFileOptions::default()
                .compression_method(method)
                .unix_permissions(0o600);
            zip.start_file(&row.name, options)
                .map_err(|_| Error::Write)?;
            self.sources[row.source].stream(&mut zip)?;
        }
        zip.finish().map_err(|_| Error::Write)?;
        if out.metadata().map_err(|_| Error::Write)?.len() != self.bytes {
            return Err(Error::Changed);
        }
        Ok(())
    }

    fn execute(
        &mut self,
        dir: &File,
        current: &impl Fn(i64, &str) -> bool,
        changed: &mut Vec<PathBuf>,
    ) -> Result<()> {
        for source in &self.sources {
            if !current(source.id, &source.path) {
                return Err(Error::Changed);
            }
            source.unchanged()?;
        }
        let count = if self.operation == Operation::Pack {
            1
        } else {
            self.rows.len()
        };
        for index in 0..count {
            if self.rows[index].status == "skipped" {
                continue;
            }
            let leaf = self.leaf(index);
            let stamp = destination::publish_in(dir, leaf, |out| {
                if self.operation == Operation::Pack {
                    self.write_archive(out)?;
                } else {
                    let row = &self.rows[index];
                    let entry = row.member.as_ref().ok_or(Error::Invalid)?;
                    let source = &self.sources[row.source];
                    let mut file = source.open()?;
                    entry.extract_checked(entry.input(&mut file, source.central)?, out)?;
                    source.unchanged()?;
                }
                self.open_folder()?;
                Ok(())
            })?;
            changed.push(self.target.join(leaf));
            self.created.push(Output { index, stamp });
            self.status(index, "done");
        }
        for source in &self.sources {
            source.unchanged()?;
        }
        self.open_folder()?;
        Ok(())
    }

    // Roll back only this batch's own outputs. Retain failed rows for retry.
    fn restore(&mut self, dir: &File, changed: &mut Vec<PathBuf>) {
        for output in std::mem::take(&mut self.created).into_iter().rev() {
            let i = output.index;
            let leaf = self.leaf(i);
            match destination::remove_created(dir, leaf, output.stamp) {
                Ok(()) => {
                    changed.push(self.target.join(leaf));
                    self.status(i, "restored");
                }
                Err(_) => {
                    self.status(i, "retained");
                    self.created.push(output);
                }
            }
        }
    }
}

#[derive(Default)]
pub struct Workbench {
    serial: u64,
    pending: Option<Batch>,
}

impl Workbench {
    pub fn run(
        &mut self,
        request: Request,
        current: impl Fn(i64, &str) -> bool,
        changed: &mut Vec<PathBuf>,
    ) -> Result<&Batch> {
        match request {
            Request::Preview {
                items,
                target,
                operation,
                name,
                policy,
            } => {
                self.pending = None;
                self.serial += 1;
                let mut batch = Batch {
                    revision: self.serial,
                    operation,
                    target,
                    name,
                    policy,
                    sources: vec![],
                    rows: vec![],
                    bytes: 0,
                    state: "preview",
                    error: None,
                    folder: (0, 0),
                    created: vec![],
                };
                batch.prepare(items, &current)?;
                Ok(self.pending.insert(batch))
            }
            Request::Commit { revision } => {
                if !self.pending.as_ref().is_some_and(|p| {
                    p.revision == revision
                        && p.state == "preview"
                        && p.rows.iter().any(|r| r.status == "ready")
                }) {
                    return Err(Error::Changed);
                }
                let mut batch = self.pending.take().ok_or(Error::Changed)?;
                let dir = batch.open_folder()?;
                if let Err(error) = batch.execute(&dir, &current, changed) {
                    batch.error = Some(error);
                    batch.restore(&dir, changed);
                    batch.state = if batch.created.is_empty() {
                        "failed"
                    } else {
                        "partial"
                    };
                    for row in &mut batch.rows {
                        if row.status == "ready" {
                            row.status = "cancelled";
                        }
                    }
                } else {
                    batch.state = "done";
                }
                for row in &mut batch.rows {
                    row.member = None;
                }
                Ok(self.pending.insert(batch))
            }
        }
    }
}

impl Batch {
    /// Log one row per destination. A packed ZIP is undone as a single file.
    pub fn record<'a, R>(
        &self,
        transfers: &'a mut transfer::Transfers<R>,
    ) -> &'a mut transfer::Batch<R> {
        let packing = self.operation == Operation::Pack;
        let mut stamps = vec![None; self.rows.len()];
        for output in &self.created {
            stamps[output.index] = Some(output.stamp);
        }
        let outputs = if packing {
            let labels = self
                .sources
                .iter()
                .map(|s| s.path.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            vec![(
                labels,
                self.target.join(&self.name),
                self.rows[0].status,
                stamps[0],
            )]
        } else {
            self.rows
                .iter()
                .enumerate()
                .map(|(i, r)| {
                    (
                        format!("{} › {}", self.sources[r.source].path, r.name),
                        self.target.join(&r.target),
                        r.status,
                        stamps[i],
                    )
                })
                .collect()
        };
        let record = transfers.record_archive(packing, self.target.clone(), self.folder, outputs);
        if packing {
            record.file_count = self.sources.len();
        }
        record
    }
}
