//! Single-file ZIP browsing. Limit the central directory *before* allocating
//! for untrusted counts. Only classic single-disk Stored/Deflate members can
//! be extracted. No archive-supplied directory or permissions are recreated.
use crate::file_ops::{file_identity, identity};
use serde::{Deserialize, Serialize};
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::{FileExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

mod destination;
#[cfg(test)]
mod tests;
pub mod workbench;

const MAX_ARCHIVE: u64 = 2 * 1024 * 1024 * 1024;
const MAX_DIRECTORY: usize = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 10_000;
const MAX_MEMBER: u64 = 64 * 1024 * 1024;
const MAX_RATIO: u64 = 200;

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Error {
    Unavailable,
    Changed,
    Invalid,
    Unsupported,
    Unsafe,
    Folder,
    Limit,
    Exists,
    Write,
    Busy,
}
type Result<T> = std::result::Result<T, Error>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub id: i64,
    pub path: String,
    pub extract: Option<Extraction>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Extraction {
    revision: String,
    index: usize,
    directory: PathBuf,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Reply {
    Listing {
        revision: String,
        entries: Vec<Entry>,
    },
    Extracted {
        path: PathBuf,
    },
}

#[derive(Debug, Serialize)]
pub struct Entry {
    name: String,
    size: u64,
    compressed: u64,
    issue: Option<Error>,
    #[serde(skip)]
    offset: u64,
    #[serde(skip)]
    flags: u16,
    #[serde(skip)]
    method: u16,
    #[serde(skip)]
    crc: u32,
}

// Callers first slice a complete fixed-length ZIP header.
fn u16_at(header: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(header[at..at + 2].try_into().unwrap())
}
fn u32_at(header: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(header[at..at + 4].try_into().unwrap())
}
fn read_at(file: &File, at: u64, len: usize) -> Result<Vec<u8>> {
    let mut buf = vec![0; len];
    file.read_exact_at(&mut buf, at)
        .map_err(|_| Error::Invalid)?;
    Ok(buf)
}

fn member_issue(
    name: &str,
    flags: u16,
    method: u16,
    attributes: u32,
    size: u64,
    compressed: u64,
) -> Option<Error> {
    let mode = (attributes >> 16) & 0o170000;
    let trimmed = name.strip_suffix('/').unwrap_or(name);
    // Reject unsafe paths even though we only create a single leaf. Interpret
    // Unix type bits even if the creator field was incorrectly set to DOS.
    if !matches!(mode, 0 | 0o100000 | 0o040000)
        || name.contains(['\\', ':', '\u{fffd}'])
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        || trimmed
            .split('/')
            .any(|part| matches!(part, "" | "." | "..") || part.len() > 255)
    {
        Some(Error::Unsafe)
    } else if name.ends_with('/') || mode == 0o040000 || attributes & 0x10 != 0 {
        Some(Error::Folder)
    } else if !matches!(method, 0 | 8) || flags & !(0x800 | 0x08 | 0x06) != 0 {
        Some(Error::Unsupported)
    } else if size > MAX_MEMBER || compressed > MAX_MEMBER || size > compressed * MAX_RATIO {
        Some(Error::Limit)
    } else if method == 0 && size != compressed {
        Some(Error::Invalid)
    } else {
        None
    }
}

fn directory(file: &File, len: u64) -> Result<(u64, Vec<Entry>)> {
    if len > MAX_ARCHIVE {
        return Err(Error::Limit);
    }
    // End of central directory, followed by at most a u16-sized comment.
    let start = len.saturating_sub(22 + u16::MAX as u64);
    let tail = read_at(file, start, (len - start) as usize)?;
    let pos = tail
        .windows(22)
        .enumerate()
        .rev()
        .find_map(|(pos, h)| {
            (h.starts_with(b"PK\x05\x06") && pos + 22 + u16_at(h, 20) as usize == tail.len())
                .then_some(pos)
        })
        .ok_or(Error::Invalid)?;
    let end = &tail[pos..];
    let count = u16_at(end, 10) as usize;
    let bytes = u32_at(end, 12) as usize;
    let offset = u32_at(end, 16) as u64;
    if count > MAX_ENTRIES || bytes > MAX_DIRECTORY {
        return Err(Error::Limit);
    }
    if u32_at(end, 4) != 0
        || u16_at(end, 8) as usize != count
        || offset + bytes as u64 != start + pos as u64
    {
        return Err(Error::Unsupported);
    }
    let data = read_at(file, offset, bytes)?;
    let mut cursor = data.as_slice();
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        let h = cursor.get(..46).ok_or(Error::Invalid)?;
        if !h.starts_with(b"PK\x01\x02") {
            return Err(Error::Invalid);
        }
        if u16_at(h, 34) != 0 {
            return Err(Error::Unsupported);
        }
        let name_len = u16_at(h, 28) as usize;
        let next = 46 + name_len + u16_at(h, 30) as usize + u16_at(h, 32) as usize;
        if name_len > 1024 {
            return Err(Error::Limit);
        }
        let raw = cursor.get(46..46 + name_len).ok_or(Error::Invalid)?;
        let name = String::from_utf8_lossy(raw).into_owned();
        let (flags, method) = (u16_at(h, 8), u16_at(h, 10));
        let (size, compressed) = (u32_at(h, 24) as u64, u32_at(h, 20) as u64);
        entries.push(Entry {
            issue: member_issue(&name, flags, method, u32_at(h, 38), size, compressed),
            name,
            size,
            compressed,
            flags,
            method,
            crc: u32_at(h, 16),
            offset: u32_at(h, 42) as u64,
        });
        cursor = cursor.get(next..).ok_or(Error::Invalid)?;
    }
    if !cursor.is_empty() {
        return Err(Error::Invalid);
    }
    Ok((offset, entries))
}

impl Entry {
    fn input<'a>(&self, file: &'a mut File, central: u64) -> Result<std::io::Take<&'a mut File>> {
        let h = read_at(file, self.offset, 30)?;
        let name_len = u16_at(&h, 26) as usize;
        let start = self.offset + 30 + name_len as u64 + u16_at(&h, 28) as u64;
        if !h.starts_with(b"PK\x03\x04")
            || u16_at(&h, 6) != self.flags
            || u16_at(&h, 8) != self.method
            || start + self.compressed > central
            || name_len != self.name.len()
            || read_at(file, self.offset + 30, name_len)? != self.name.as_bytes()
        {
            return Err(Error::Invalid);
        }
        if self.flags & 8 == 0
            && (u32_at(&h, 14) != self.crc
                || u32_at(&h, 18) as u64 != self.compressed
                || u32_at(&h, 22) as u64 != self.size)
        {
            return Err(Error::Invalid);
        }
        file.seek(SeekFrom::Start(start))
            .map_err(|_| Error::Invalid)?;
        Ok(file.take(self.compressed))
    }

    fn extract_checked(&self, raw: impl Read, output: &mut File) -> Result<()> {
        match self.method {
            0 => self.copy_checked(raw, output),
            8 => {
                let mut decoder = flate2::read::DeflateDecoder::new(raw);
                self.copy_checked(&mut decoder, output)?;
                // Both ZIP headers can include padding after the final block.
                // Count bytes consumed by Deflate, excluding buffered read-ahead.
                let consumed = decoder.total_in();
                if self.size > consumed * MAX_RATIO {
                    return Err(Error::Limit);
                }
                if consumed != self.compressed {
                    return Err(Error::Invalid);
                }
                Ok(())
            }
            _ => Err(Error::Unsupported),
        }
    }

    fn copy_checked(&self, input: impl Read, mut output: impl std::io::Write) -> Result<()> {
        let mut input = input.take(self.size + 1);
        let mut crc = crc32fast::Hasher::new();
        let mut written = 0u64;
        let mut buf = [0u8; 32768];
        loop {
            let n = input.read(&mut buf).map_err(|_| Error::Invalid)?;
            if n == 0 {
                break;
            }
            written += n as u64;
            if written > self.size {
                return Err(Error::Limit);
            }
            crc.update(&buf[..n]);
            output.write_all(&buf[..n]).map_err(|_| Error::Write)?;
        }
        if written != self.size || crc.finalize() != self.crc {
            return Err(Error::Invalid);
        }
        Ok(())
    }
}

pub fn run(request: Request) -> Result<Reply> {
    let path = Path::new(&request.path);
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Err(Error::Unsupported);
    }
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| Error::Unavailable)?;
    let stamp = file_identity(&file.metadata().map_err(|_| Error::Unavailable)?)
        .ok_or(Error::Unavailable)?;
    let revision = format!("{stamp:?}");
    if request
        .extract
        .as_ref()
        .is_some_and(|e| e.revision != revision)
    {
        return Err(Error::Changed);
    }
    let (central, entries) = directory(&file, stamp.2)?;
    let unchanged = || {
        if identity(path) == Some(stamp) {
            Ok(())
        } else {
            Err(Error::Changed)
        }
    };
    unchanged()?;
    let Some(extract) = request.extract else {
        return Ok(Reply::Listing { revision, entries });
    };
    let entry = entries.get(extract.index).ok_or(Error::Changed)?;
    if let Some(issue) = entry.issue {
        return Err(issue);
    }
    let leaf = entry.name.rsplit('/').next().ok_or(Error::Unsafe)?;
    let input = entry.input(&mut file, central)?;
    destination::publish(&extract.directory, leaf, |out| {
        entry.extract_checked(input, out)?;
        unchanged()
    })?;
    Ok(Reply::Extracted {
        path: extract.directory.join(leaf),
    })
}
