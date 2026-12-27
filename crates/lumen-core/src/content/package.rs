//! Read selected XML parts in place. Never follow relationships or run macros.
use super::{append_markup, MAX_TEXT_CHARS};
use anyhow::Result;
use std::borrow::Cow;
use std::fs::File;
use std::io::{Cursor, Read, Seek};
use std::path::Path;
use zip::ZipArchive;

const PART_LIMIT: u64 = 32 * 1024 * 1024;
const SMALL_ARCHIVE: u64 = 256 * 1024;

pub(super) enum Package {
    Word,
    Slides,
    Workbook,
    OpenDocument,
    Epub,
}

impl Package {
    pub(super) fn read(&self, path: &Path, size: u64) -> Result<String> {
        let mut file = File::open(path)?;
        // ZIP directory entries and each local header require many small reads
        // and seeks. Keep those in memory for small files, bounded even when
        // the file grows after the metadata check.
        if size <= SMALL_ARCHIVE {
            let mut bytes = Vec::with_capacity(size as usize + 1);
            (&mut file)
                .take(SMALL_ARCHIVE + 1)
                .read_to_end(&mut bytes)?;
            if bytes.len() as u64 <= SMALL_ARCHIVE {
                return self.extract(Cursor::new(bytes));
            }
            file.rewind()?;
        }
        self.extract(file)
    }

    fn wants(&self, name: &str) -> bool {
        match self {
            Self::Word => {
                name == "word/document.xml"
                    || (name.starts_with("word/footnotes") && name.ends_with(".xml"))
            }
            Self::Slides => name.starts_with("ppt/slides/slide") && name.ends_with(".xml"),
            Self::Workbook => {
                name == "xl/sharedStrings.xml"
                    || name
                        .strip_prefix("xl/worksheets/")
                        .is_some_and(|part| part.ends_with(".xml") && !part.contains('/'))
            }
            Self::OpenDocument => name == "content.xml",
            Self::Epub => {
                let name = name.to_ascii_lowercase();
                (name.ends_with(".xhtml") || name.ends_with(".html") || name.ends_with(".htm"))
                    && !name.contains("toc")
            }
        }
    }

    fn extract(&self, reader: impl Read + Seek) -> Result<String> {
        let mut zip = ZipArchive::new(reader)?;
        let mut parts: Vec<_> = zip
            .file_names()
            .enumerate()
            .filter_map(|(i, name)| self.wants(name).then_some(i))
            .collect();
        // Same numeric order as before (slide2 before slide10). Compute each
        // key once, borrow names, then release the directory before reading.
        parts.sort_by_cached_key(|&index| {
            let name = zip.name_for_index(index).unwrap();
            let digits: Vec<_> = name.bytes().filter(u8::is_ascii_digit).collect();
            (digits.len(), digits, name)
        });
        let mut out = String::new();
        let mut xml = Vec::new();
        for index in parts {
            let mut part = zip.by_index(index)?;
            xml.clear();
            xml.reserve(part.size().min(SMALL_ARCHIVE) as usize + 1);
            (&mut part).take(PART_LIMIT).read_to_end(&mut xml)?;
            // Lossy decoding also handles a character split by the byte cap.
            let source = match std::str::from_utf8(&xml) {
                Ok(s) => Cow::Borrowed(s),
                Err(_) => String::from_utf8_lossy(&xml),
            };
            if matches!(self, Self::Workbook) && part.name() != "xl/sharedStrings.xml" {
                append_inline_strings(&source, &mut out);
            } else {
                append_markup(&source, &mut out);
            }
            out.push('\n');
            if out.len() > MAX_TEXT_CHARS * 4 {
                break;
            }
        }
        Ok(out)
    }
}

// An inline cell stores text in <is><t> or in several <is><r><t> runs.
// <v> may be a shared-string index, a number or a cached formula result.
// Keep only text runs and allow an XML namespace prefix on every element.
fn append_inline_strings(mut xml: &str, out: &mut String) {
    if !xml.contains("<is") && !xml.contains(":is") {
        return;
    }
    let mut inline = false;
    let mut text = false;
    let mut phonetic = false;
    while let Some((before, tag)) = xml.split_once('<') {
        if text {
            append_markup(before, out);
        }
        if let Some(comment) = tag.strip_prefix("!--") {
            let Some((_, tail)) = comment.split_once("-->") else {
                break;
            };
            xml = tail;
            continue;
        }
        if let Some(data) = tag.strip_prefix("![CDATA[") {
            let Some((value, tail)) = data.split_once("]]>") else {
                break;
            };
            if text {
                out.push_str(value);
            }
            xml = tail;
            continue;
        }
        let Some((tag, tail)) = tag.split_once('>') else {
            break;
        };
        xml = tail;
        let open = !tag.starts_with('/') && !tag.ends_with('/');
        let name = tag
            .strip_prefix('/')
            .unwrap_or(tag)
            .as_bytes()
            .split(|b| b.is_ascii_whitespace() || *b == b'/')
            .next()
            .unwrap_or_default();
        match name.rsplit(|&b| b == b':').next().unwrap_or_default() {
            b"is" => {
                inline = open;
                text = false;
                phonetic = false;
                if open {
                    out.push(' ');
                }
            }
            b"rPh" if inline => phonetic = open,
            b"t" if inline => text = open && !phonetic,
            _ => {}
        }
    }
}
