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
const MIN_MARKER_SCAN: usize = 4 * 1024;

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
                read_large_worksheet(reader, &mut xml, &mut out)?;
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

// Append complete cells as we go. The caller parses the final buffer and
// applies a single byte limit to the reader across all windows.
fn read_large_worksheet(
    mut reader: impl Read,
    xml: &mut Vec<u8>,
    out: &mut String,
) -> std::io::Result<()> {
    xml.reserve(SHEET_WINDOW + 1);
    loop {
        let need = SHEET_WINDOW - xml.len();
        let read = reader.by_ref().take(need as u64).read_to_end(xml)?;
        if read < need {
            return Ok(());
        }
        let keep = if let Some(tail) = from_first_worksheet_tag(xml) {
            match parse_worksheet::<true>(tail, out) {
                WorksheetTail::BetweenCells(rest) => split_tag_len(rest),
                WorksheetTail::Incomplete { bytes, written } => {
                    // Replay the entire cell, including any runs and leading
                    // space already emitted, once we have more input.
                    out.truncate(written);
                    bytes
                }
            }
        } else {
            split_tag_len(xml)
        };
        xml.copy_within(SHEET_WINDOW - keep.., 0);
        xml.truncate(keep);
        // Avoid repeatedly parsing a long cell, comment or namespace.
        if keep > SHEET_WINDOW / 2 {
            break;
        }
    }
    xml.reserve(SMALL_ARCHIVE as usize + 1 - xml.len());
    reader.read_to_end(xml)?;
    Ok(())
}

// Reuse the window check so the parser doesn't visit the formula rows
// before the first marker again. Keep the entire namespace prefix.
fn from_first_worksheet_tag(xml: &[u8]) -> Option<&[u8]> {
    let start = memchr2(b'i', b'!', xml)?.saturating_sub(1);
    let marker = start + first_worksheet_marker(&xml[start..])?;
    let tag = memrchr(b'<', &xml[..=marker]).unwrap_or(0);
    Some(&xml[tag..])
}

// Keep the last '<' and any namespace prefix across a window boundary.
fn split_tag_len(xml: &[u8]) -> usize {
    xml.len() - memrchr(b'<', xml).unwrap_or(0)
}

// Lossy decoding also handles a character split by the byte cap.
fn decode(xml: &[u8]) -> Cow<'_, str> {
    match std::str::from_utf8(xml) {
        Ok(s) => Cow::Borrowed(s),
        Err(_) => String::from_utf8_lossy(xml),
    }
}

fn namespaced_tag_start(xml: &[u8], colon: usize) -> Option<usize> {
    memrchr(b'<', &xml[..colon]).or_else(|| memchr(b'<', xml))
}

fn first_worksheet_marker(xml: &[u8]) -> Option<usize> {
    use std::sync::LazyLock;

    static IS: LazyLock<memmem::Finder<'static>> = LazyLock::new(|| memmem::Finder::new(b"is"));
    static DECL: LazyLock<memmem::Finder<'static>> = LazyLock::new(|| memmem::Finder::new(b"<!"));

    // Search both <is and :is at once. Skipping byte zero makes the
    // returned offset point to the byte immediately before "is".
    let mut first = xml.len();
    if let Some(pos) = IS.find(xml.get(1..)?) {
        if matches!(xml[pos], b'<' | b':') {
            first = pos;
        } else {
            // A repeated sheet name like "This" can produce a false hit
            // in every formula. Switch to full markers for the rest.
            for marker in [b"<is", b":is"] {
                if let Some(offset) = memmem::find(&xml[pos..first], marker) {
                    first = pos + offset;
                }
            }
        }
    }
    // A comment or CDATA must win over any marker inside it.
    DECL.find(&xml[..first])
        .or((first < xml.len()).then_some(first))
}

// Start with a small block, then double the distance scanned. Repeated
// comments or namespaced cells must not rescan the rest of a large sheet.
fn sparse_inline_tag(xml: &[u8], mut start: usize) -> Option<usize> {
    loop {
        let end = (start + start.max(MIN_MARKER_SCAN)).min(xml.len());
        if let Some(offset) = first_worksheet_marker(&xml[start..end]) {
            let pos = start + offset;
            return if xml[pos] == b':' {
                namespaced_tag_start(xml, pos)
            } else {
                Some(pos)
            };
        }
        if end == xml.len() {
            return None;
        }
        // A three-byte marker can straddle two blocks.
        start = end - 2;
    }
}

// Look for <is or <prefix:is in the original bytes. A shared-only worksheet
// needs no decoding, and references between plain cells need no tag parsing.
#[inline(always)]
fn next_inline_tag(xml: &[u8]) -> Option<usize> {
    for (hits, pos) in memchr2_iter(b'i', b'!', xml).enumerate() {
        if pos == 0 {
            continue;
        }
        // Attributes and cross-sheet formulas can contain many 'i' and
        // '!' bytes. A single late cell in a numeric sheet rarely does.
        if hits == 32 && pos < MIN_MARKER_SCAN {
            return sparse_inline_tag(xml, pos - 1);
        }
        match &xml[pos - 1..] {
            [b'<', b'!', ..] | [b'<', b'i', b's', ..] => return Some(pos - 1),
            [b':', b'i', b's', ..] => {
                return namespaced_tag_start(xml, pos - 1);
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
    let Some(cell) = tag.strip_prefix(b"<is>") else {
        return prefixed_inline_cell(tag);
    };
    let text = cell.strip_prefix(b"<t>")?;
    let (value, rest) = text.split_at(memchr2(b'<', b'&', text)?);
    Some((value, rest.strip_prefix(b"</t></is>")?))
}

// Some writers qualify every element, e.g. <x:is><x:t>…</x:t></x:is>.
// Only take this shortcut when all four tags use the same simple prefix.
fn prefixed_inline_cell(tag: &[u8]) -> Option<(&[u8], &[u8])> {
    let name = tag.strip_prefix(b"<")?;
    let end = name.iter().position(|b| !b.is_ascii_alphanumeric())?;
    let (prefix, rest) = name.split_at(end);
    if prefix.is_empty() {
        return None;
    }
    let tag = rest.strip_prefix(b":is><")?.strip_prefix(prefix)?;
    let text = tag
        .strip_prefix(b":t>")
        .or_else(|| tag.strip_prefix(br#":t xml:space="preserve">"#))?;
    let (value, rest) = text.split_at(memchr2(b'<', b'&', text)?);
    let tail = rest
        .strip_prefix(b"</")?
        .strip_prefix(prefix)?
        .strip_prefix(b":t></")?
        .strip_prefix(prefix)?
        .strip_prefix(b":is>")?;
    Some((value, tail))
}

// A bare <r> groups text without changing its value or spacing. Only
// commit a value once its closing tag is present.
#[inline]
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
    } else if let [byte @ 0..=0x7f] = value {
        // Excel can split a label into individually formatted characters.
        // A single ASCII byte is already a complete UTF-8 character.
        out.push(char::from(*byte));
    } else {
        out.push_str(&decode(value));
    }
    Some(tail.strip_prefix(b"</r>").unwrap_or(tail))
}

// Consume adjacent simple runs. Leave the first unfamiliar tag intact so
// the general parser can resume inside the same cell, even mid-formatting.
#[inline(always)]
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

// Only restart outside an inline cell so run, text and phonetic state
// stay together. The final buffer keeps all output, even at a byte cap.
enum WorksheetTail<'a> {
    BetweenCells(&'a [u8]),
    Incomplete { bytes: usize, written: usize },
}

// An inline cell stores text in <is><t> or in several <is><r><t> runs.
// <v> may be a shared-string index, a number or a cached formula result.
// Keep only text runs and allow an XML namespace prefix on every element.
fn append_worksheet(xml: &[u8], out: &mut String) {
    parse_worksheet::<false>(xml, out);
}

fn parse_worksheet<'a, const PARTIAL: bool>(
    mut xml: &'a [u8],
    out: &mut String,
) -> WorksheetTail<'a> {
    let mut inline = false;
    let mut text = false;
    let mut phonetic = false;
    let mut pending = WorksheetTail::BetweenCells(xml);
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
            if PARTIAL {
                pending = WorksheetTail::Incomplete {
                    bytes: tag.len(),
                    written: out.len(),
                };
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
                return pending;
            };
            xml = &comment[end + 3..];
            continue;
        }
        if let Some(data) = tag.strip_prefix(b"![CDATA[") {
            let Some(end) = memmem::find(data, b"]]>") else {
                return pending;
            };
            if text {
                out.push_str(&decode(&data[..end]));
            }
            xml = &data[end + 3..];
            continue;
        }
        let Some(end) = memchr(b'>', tag) else {
            return pending;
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
    if inline {
        pending
    } else {
        WorksheetTail::BetweenCells(xml)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worksheet_markers_skip_unrelated_is_and_keep_the_earliest_match() {
        for prefix in ["", "is", "This!A1", "<f>This!A1+This!B1</f>"] {
            for suffix in [
                "<is><x:is>",
                "<sheet:is><is>",
                "<!-- <is> -->",
                "<![CDATA[<x:is>]]>",
                "is<!<is",
                "is:is<!",
                "is<is<!",
                "is:issue",
            ] {
                let xml = format!("{prefix}{suffix}");
                for end in 0..=xml.len() {
                    let bytes = &xml.as_bytes()[..end];
                    let expected = (0..end).find(|&i| {
                        let tail = &bytes[i..];
                        tail.starts_with(b"<is")
                            || tail.starts_with(b":is")
                            || tail.starts_with(b"<!")
                    });
                    assert_eq!(first_worksheet_marker(bytes), expected, "{xml} at {end}");
                }
            }
        }
    }

    #[test]
    fn prefixed_plain_cells_require_matching_complete_tags() {
        let cell = "<ns1:is><ns1:t> 年報 </ns1:t></ns1:is>";
        for end in 0..cell.len() {
            assert_eq!(plain_inline_cell(&cell.as_bytes()[..end]), None);
        }
        let xml = format!("{cell}<is>");
        assert_eq!(
            plain_inline_cell(xml.as_bytes()),
            Some((" 年報 ".as_bytes(), b"<is>".as_slice()))
        );
        for other in [
            "<x:is><y:t>A</y:t></x:is>",
            "<x:is><x:t>A</y:t></x:is>",
            "<x:is><x:t>A</x:t></y:is>",
            "<x:is><x:t>Q&amp;A</x:t></x:is>",
            "<x:is><x:t xml:space='preserve'> A </x:t></x:is>",
            "<x:is><x:t>A</x:t><x:t>B</x:t></x:is>",
        ] {
            assert_eq!(plain_inline_cell(other.as_bytes()), None, "{other}");
        }
    }

    #[test]
    fn prefixed_preserve_cells_keep_spaces_and_require_a_single_plain_value() {
        let cell = r#"<ns1:is><ns1:t xml:space="preserve"> 年報 </ns1:t></ns1:is>"#;
        for end in 0..cell.len() {
            assert_eq!(plain_inline_cell(&cell.as_bytes()[..end]), None);
        }
        let xml = format!("{cell}<is>");
        assert_eq!(
            plain_inline_cell(xml.as_bytes()),
            Some((" 年報 ".as_bytes(), b"<is>".as_slice()))
        );
        for other in [
            r#"<x:is><x:t xml:space="preserve">Q&amp;A</x:t></x:is>"#,
            r#"<x:is><x:t xml:space="preserve">A</x:t><x:t>B</x:t></x:is>"#,
            r#"<x:is><x:t xml:space="preserve">A</y:t></x:is>"#,
            r#"<x:is><x:t xml:space="preserve" id="1">A</x:t></x:is>"#,
        ] {
            assert_eq!(plain_inline_cell(other.as_bytes()), None, "{other}");
        }
    }

    #[test]
    fn short_runs_only_commit_complete_text() {
        for byte in 0..=u8::MAX {
            if matches!(byte, b'<' | b'&') {
                continue;
            }
            let mut run = *b"<r><t>?</t></r>";
            run[6] = byte;
            let mut out = String::from("lead");
            for end in 0..11 {
                assert_eq!(append_plain_text(&run[..end], &mut out), None);
                assert_eq!(out, "lead");
            }
            assert_eq!(append_plain_text(&run, &mut out), Some(&b""[..]));
            assert_eq!(out, format!("lead{}", String::from_utf8_lossy(&[byte])));
        }
    }

    #[test]
    fn sparse_scan_keeps_the_first_marker_across_block_boundaries() {
        for marker in ["<is>", "<prefix:is>", "<!--", "<![CDATA["] {
            for split in 0..=marker.len() {
                let mut xml = b"<f>A!B</f>".repeat(32);
                // The 33rd candidate starts the block scan one byte before '!'.
                let start = xml.len() + MIN_MARKER_SCAN - split;
                xml.extend_from_slice(b"A!");
                xml.resize(start, b' ');
                xml.extend_from_slice(marker.as_bytes());
                xml.extend_from_slice(b"<is><t>later</t></is>");
                assert_eq!(next_inline_tag(&xml), Some(start), "{marker} at {split}");
            }
        }
    }

    #[test]
    fn complete_cells_are_emitted_once_across_window_boundaries() {
        let head = b"<is><t>header</t></is>";
        let cell = concat!(
            "<x:is><r><t>年</t></r><rPh><t>hidden</t></rPh>",
            "<t>報 &amp; <!--ignore--><![CDATA[Q1]]></t></x:is>",
        )
        .as_bytes();
        let rows = b"<row><c><v>42</v></c></row>".repeat(SHEET_WINDOW / 10);
        for split in 0..=cell.len() {
            let mut data = head.to_vec();
            data.resize(SHEET_WINDOW - split - 6, b' ');
            data.extend_from_slice(b"<row/>");
            data.extend_from_slice(cell);
            data.extend_from_slice(&rows);
            data.extend_from_slice(b"<is><t>end</t></is>");

            let mut out = String::from("previous");
            let mut tail = Vec::new();
            read_large_worksheet(&data[..], &mut tail, &mut out).unwrap();
            assert!(tail.len() < SHEET_WINDOW, "split at {split}");
            append_worksheet(&tail, &mut out);
            assert_eq!(out, "previous header 年報 & Q1 end", "split at {split}");
        }
    }
}
