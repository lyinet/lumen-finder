//! Read selected XML parts in place. Never follow relationships or run macros.
use super::{append_markup, append_shared_strings, MAX_TEXT_CHARS};
use anyhow::Result;
use memchr::{memchr, memchr2, memchr2_iter, memmem, memrchr};
use std::borrow::Cow;
use std::fs::File;
use std::io::{Cursor, Read, Seek};
use std::path::Path;
use zip::ZipArchive;

const PART_LIMIT: u64 = 32 * 1024 * 1024;
const SMALL_ARCHIVE: u64 = 256 * 1024;
const SHEET_WINDOW: usize = 32 * 1024;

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
            let worksheet = matches!(self, Self::Workbook) && part.name() != "xl/sharedStrings.xml";
            let size = part.size();
            let mut reader = (&mut part).take(PART_LIMIT);
            xml.clear();
            if worksheet && size > SMALL_ARCHIVE {
                read_large_worksheet(reader, &mut xml)?;
            } else {
                xml.reserve(size.min(SMALL_ARCHIVE) as usize + 1);
                reader.read_to_end(&mut xml)?;
            }
            match self {
                Self::Workbook if worksheet => append_worksheet(&xml, &mut out),
                Self::Workbook => append_shared_strings(&decode(&xml), &mut out),
                _ => append_markup(&decode(&xml), &mut out),
            }
            out.push('\n');
            if out.len() > MAX_TEXT_CHARS * 4 {
                break;
            }
        }
        Ok(out)
    }
}

// Discard worksheet prefixes that cannot contribute text. Keep one limit
// across all windows, including the bytes that the parser never sees.
fn read_large_worksheet(mut reader: impl Read, xml: &mut Vec<u8>) -> std::io::Result<()> {
    xml.reserve(SHEET_WINDOW + 1);
    loop {
        let need = SHEET_WINDOW - xml.len();
        let read = reader.by_ref().take(need as u64).read_to_end(xml)?;
        if read < need {
            return Ok(());
        }
        // A formula can contain many '!' references and attributes often
        // contain 'i'. Only these markers can start an inline string,
        // comment or CDATA section. Leave them to the normal parser.
        if let Some(first) = memchr2(b'i', b'!', xml) {
            let tail = &xml[first.saturating_sub(1)..];
            if memmem::find(tail, b"<is").is_some()
                || memmem::find(tail, b":is").is_some()
                || memmem::find(tail, b"<!").is_some()
            {
                break;
            }
        }
        // The last tag (including an arbitrary namespace prefix) may
        // cross the boundary. Fall back if we can't free half a window.
        let Some(start) = memrchr(b'<', xml).filter(|&i| i >= SHEET_WINDOW / 2) else {
            break;
        };
        xml.copy_within(start.., 0);
        xml.truncate(SHEET_WINDOW - start);
    }
    xml.reserve(SMALL_ARCHIVE as usize + 1 - xml.len());
    reader.read_to_end(xml)?;
    Ok(())
}

// Lossy decoding also handles a character split by the byte cap.
fn decode(xml: &[u8]) -> Cow<'_, str> {
    match std::str::from_utf8(xml) {
        Ok(s) => Cow::Borrowed(s),
        Err(_) => String::from_utf8_lossy(xml),
    }
}

// Look for <is or <prefix:is in the original bytes. A shared-only worksheet
// needs no decoding, and references between plain cells need no tag parsing.
fn next_inline_tag(xml: &[u8]) -> Option<usize> {
    for pos in memchr2_iter(b'i', b'!', xml) {
        if pos == 0 {
            continue;
        }
        match &xml[pos - 1..] {
            [b'<', b'!', ..] | [b'<', b'i', b's', ..] => return Some(pos - 1),
            [b':', b'i', b's', ..] => {
                return memrchr(b'<', &xml[..pos]).or_else(|| memchr(b'<', xml));
            }
            // The type attribute often ends immediately before <is>. Skip
            // both 'i' candidates in "inlineStr" only for that exact layout.
            [b'"' | b'\'', b'i', ..] => {
                let Some([b'"' | b'\'', b'>', cell @ ..]) = xml[pos..].strip_prefix(b"inlineStr")
                else {
                    continue;
                };
                if cell.starts_with(b"<is>") {
                    return Some(xml.len() - cell.len());
                }
            }
            _ => {}
        }
    }
    None
}

// Match the entire single-value cell before writing anything. An entity
// or a different closing tag leaves the original input for the run parser.
fn plain_inline_cell(tag: &[u8]) -> Option<(&[u8], &[u8])> {
    let text = tag.strip_prefix(b"<is><t>")?;
    let (value, rest) = text.split_at(memchr2(b'<', b'&', text)?);
    Some((value, rest.strip_prefix(b"</t></is>")?))
}

// A bare <r> groups text without changing its value or spacing. Commit
// nothing until the entire text element is known to be plain.
fn append_plain_text<'a>(tag: &'a [u8], out: &mut String) -> Option<&'a [u8]> {
    let tag = tag.strip_prefix(b"<r>").unwrap_or(tag);
    let text = tag
        .strip_prefix(b"<t>")
        .or_else(|| tag.strip_prefix(br#"<t xml:space="preserve">"#))?;
    // A plain value ends at the first '<'. Only an '&' before it needs
    // the entity decoder.
    // Rich text often changes formatting after just one character.
    let first = match text {
        [b'<' | b'&', ..] => 0,
        [_, b'<' | b'&', ..] => 1,
        _ => memchr2(b'<', b'&', text)?,
    };
    let escaped = text[first] == b'&';
    let end = if escaped {
        first + memchr(b'<', &text[first..])?
    } else {
        first
    };
    let (value, rest) = text.split_at(end);
    let tail = rest.strip_prefix(b"</t>")?;
    if escaped {
        append_markup(&decode(value), out);
    } else {
        out.push_str(&decode(value));
    }
    Some(tail.strip_prefix(b"</r>").unwrap_or(tail))
}

// Consume adjacent simple runs. Leave the first unfamiliar tag intact so
// the general parser can resume inside the same cell, even mid-formatting.
fn append_inline_runs<'a>(tag: &'a [u8], inline: &mut bool, out: &mut String) -> Option<&'a [u8]> {
    let mut rest = tag;
    if let Some(tail) = tag.strip_prefix(b"<is>") {
        *inline = true;
        out.push(' ');
        rest = tail;
    } else if !*inline {
        return None;
    }
    loop {
        if let Some(tail) = rest.strip_prefix(b"</is>") {
            *inline = false;
            return Some(tail);
        }
        let Some(tail) = append_plain_text(rest, out) else {
            return (rest.len() < tag.len()).then_some(rest);
        };
        rest = tail;
    }
}

// An inline cell stores text in <is><t> or in several <is><r><t> runs.
// <v> may be a shared-string index, a number or a cached formula result.
// Keep only text runs and allow an XML namespace prefix on every element.
fn append_worksheet(mut xml: &[u8], out: &mut String) {
    let mut inline = false;
    let mut text = false;
    let mut phonetic = false;
    while let Some(start) = if inline {
        memchr(b'<', xml)
    } else {
        next_inline_tag(xml)
    } {
        let (before, tag) = xml.split_at(start);
        if !inline {
            if let Some((value, tail)) = plain_inline_cell(tag) {
                out.push(' ');
                out.push_str(&decode(value));
                xml = tail;
                continue;
            }
        }
        if text {
            append_markup(&decode(before), out);
        } else if !phonetic {
            if let Some(tail) = append_inline_runs(tag, &mut inline, out) {
                xml = tail;
                continue;
            }
        }
        let tag = &tag[1..];
        if let Some(comment) = tag.strip_prefix(b"!--") {
            let Some(end) = memmem::find(comment, b"-->") else {
                break;
            };
            xml = &comment[end + 3..];
            continue;
        }
        if let Some(data) = tag.strip_prefix(b"![CDATA[") {
            let Some(end) = memmem::find(data, b"]]>") else {
                break;
            };
            if text {
                out.push_str(&decode(&data[..end]));
            }
            xml = &data[end + 3..];
            continue;
        }
        let Some(end) = memchr(b'>', tag) else {
            break;
        };
        xml = &tag[end + 1..];
        let tag = &tag[..end];
        let open = !tag.starts_with(b"/") && !tag.ends_with(b"/");
        let name = tag
            .strip_prefix(b"/")
            .unwrap_or(tag)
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
