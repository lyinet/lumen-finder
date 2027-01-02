//! Machine-readable query responses for Raycast and Alfred.

use super::{alfred_no_matches, Result};
use lumen_core::{FileRecord, SearchResponse, SemanticEvidence, SemanticHit, SemanticResponse};
use serde::Serialize;
use std::io::Write;
use std::ops::Range;

const BLOCK_BYTES: usize = 16;

#[inline]
fn needs_escape(b: u8) -> bool {
    (b < 0x20) | (b == b'"') | (b == b'\\')
}

// Bit i is set if byte i needs escaping. Keep the reduction independent
// of earlier matches so the compiler can check all lanes together.
#[inline]
fn escape_mask(block: &[u8]) -> u32 {
    debug_assert!(block.len() <= BLOCK_BYTES);
    block
        .iter()
        .enumerate()
        .fold(0, |mask, (i, &b)| mask | (u32::from(needs_escape(b)) << i))
}

#[inline]
fn write_escape(out: &mut Vec<u8>, byte: u8) -> serde_json::Result<()> {
    use serde_json::ser::{CharEscape, CompactFormatter, Formatter};
    debug_assert!(needs_escape(byte));
    // Index by the original byte so each short escape is one two-byte
    // copy. Among marked bytes, only the other ASCII controls have no entry.
    const SHORT: [[u8; 2]; 256] = {
        let mut codes = [[0; 2]; 256];
        codes[b'"' as usize] = *b"\\\"";
        codes[b'\\' as usize] = *br"\\";
        codes[b'\n' as usize] = *br"\n";
        codes[b'\t' as usize] = *br"\t";
        codes[b'\r' as usize] = *br"\r";
        codes[0x08] = *br"\b";
        codes[0x0c] = *br"\f";
        codes
    };
    let code = SHORT[byte as usize];
    if code[0] != 0 {
        out.extend_from_slice(&code);
        return Ok(());
    }
    debug_assert!(byte < 0x20);
    CompactFormatter
        .write_char_escape(out, CharEscape::AsciiControl(byte))
        .map_err(serde::ser::Error::custom)
}

// Consume the marked bytes from left to right. Only ASCII bytes are marked,
// so both ends of every copied run are UTF-8 boundaries, even across blocks.
#[inline(never)]
fn write_escapes(
    out: &mut Vec<u8>,
    bytes: &[u8],
    mut start: usize,
    base: usize,
    mut mask: u32,
) -> serde_json::Result<usize> {
    // A full mask covers two complete blocks with no gaps to copy.
    // Flush any pending prefix once, then walk the bytes in order.
    if mask == u32::MAX {
        let end = base + 2 * BLOCK_BYTES;
        out.extend_from_slice(&bytes[start..base]);
        for &byte in &bytes[base..end] {
            write_escape(out, byte)?;
        }
        return Ok(end);
    }
    while mask != 0 {
        let pos = base + mask.trailing_zeros() as usize;
        if pos != start {
            // Quoted fields often leave a single byte (e.g. the comma in
            // "a","b") between escapes. Avoid a variable-length copy for it.
            if pos - start == 1 {
                out.push(bytes[start]);
            } else {
                out.extend_from_slice(&bytes[start..pos]);
            }
        }
        write_escape(out, bytes[pos])?;
        start = pos + 1;
        mask &= mask - 1;
    }
    Ok(start)
}

/// Write the contents of a JSON string. The caller supplies the surrounding
/// quotes so several escaped fragments can form one subtitle or path.
#[inline]
fn write_fragment(out: &mut Vec<u8>, text: &str) -> serde_json::Result<()> {
    let bytes = text.as_bytes();
    let mut start = 0;
    let (blocks, tail) = bytes.as_chunks::<BLOCK_BYTES>();
    // Pack two 16-byte masks into one u32. A run can cross the midpoint,
    // and the low bits still describe the earliest bytes in the input.
    let (pairs, last) = blocks.as_chunks::<2>();
    for (i, [left, right]) in pairs.iter().enumerate() {
        let mask = escape_mask(left) | (escape_mask(right) << BLOCK_BYTES);
        if mask != 0 {
            start = write_escapes(out, bytes, start, i * 2 * BLOCK_BYTES, mask)?;
        }
    }
    if let [block] = last {
        let mask = escape_mask(block);
        if mask != 0 {
            start = write_escapes(out, bytes, start, pairs.len() * 2 * BLOCK_BYTES, mask)?;
        }
    }
    if !tail.is_empty() {
        const HALF: usize = BLOCK_BYTES / 2;
        let mask = if let Some(last) = bytes.last_chunk::<BLOCK_BYTES>() {
            // Discard bits for bytes already covered by the last full block.
            escape_mask(last) >> (BLOCK_BYTES - tail.len())
        } else if let (Some(first), Some(last)) =
            (bytes.first_chunk::<HALF>(), bytes.last_chunk::<HALF>())
        {
            // Align overlapping halves of a short name before combining them.
            escape_mask(first) | (escape_mask(last) << (bytes.len() - HALF))
        } else {
            escape_mask(tail)
        };
        if mask != 0 {
            start = write_escapes(out, bytes, start, blocks.len() * BLOCK_BYTES, mask)?;
        }
    }
    out.extend_from_slice(&bytes[start..]);
    Ok(())
}

// The caller supplies the quotes. Only reuse the encoded name if its
// spelling exactly matches the suffix of the path on disk.
fn write_path(
    out: &mut Vec<u8>,
    path: &str,
    name: &str,
) -> serde_json::Result<Option<Range<usize>>> {
    let Some(prefix) = path.strip_suffix(name) else {
        write_fragment(out, path)?;
        return Ok(None);
    };
    write_fragment(out, prefix)?;
    let start = out.len();
    write_fragment(out, name)?;
    Ok(Some(start..out.len()))
}

// write_path matched the exact name suffix. The separator is one byte in
// both strings, but escapes can change the directory length.
fn encoded_parent(
    file: &FileRecord,
    start: usize,
    title: Option<&Range<usize>>,
) -> Option<Range<usize>> {
    let title = title?;
    let prefix = &file.path[..file.path.len() - file.name.len()];
    (prefix.strip_suffix('/') == Some(file.parent.as_str())).then(|| start..title.start - 1)
}

fn write_or_copy(
    out: &mut Vec<u8>,
    text: &str,
    encoded: Option<Range<usize>>,
) -> serde_json::Result<()> {
    if let Some(range) = encoded {
        out.extend_from_within(range);
        Ok(())
    } else {
        write_fragment(out, text)
    }
}

// Keep fixed keys out of Serde's string scanner. Use the core types'
// serialization for values such as floats and ordered maps.
#[inline]
fn field(out: &mut Vec<u8>, key: &[u8], value: &impl Serialize) -> serde_json::Result<()> {
    out.extend_from_slice(key);
    serde_json::to_writer(out, value)
}

// Exhaustive patterns flag new response fields at compile time. The tests
// compare both wire formats with the derived Serialize implementations.
fn file_fields(out: &mut Vec<u8>, file: &FileRecord) -> serde_json::Result<()> {
    let FileRecord {
        id,
        path,
        name,
        parent,
        ext,
        kind,
        size,
        mtime,
        offline,
        cloud,
        provider,
        snippet,
        snippet_edges,
        ocr,
    } = file;
    field(out, br#""id":"#, id)?;
    out.extend_from_slice(br#","path":""#);
    let start = out.len();
    let title = write_path(out, path, name)?;
    let directory = encoded_parent(file, start, title.as_ref());
    out.extend_from_slice(br#"","name":""#);
    write_or_copy(out, name, title)?;
    out.extend_from_slice(br#"","parent":""#);
    write_or_copy(out, parent, directory)?;
    out.extend_from_slice(br#"","ext":""#);
    // Short extensions rarely need escaping. Keep longer ones on the block scanner.
    if ext.len() < BLOCK_BYTES / 2 && !ext.bytes().any(needs_escape) {
        out.extend_from_slice(ext.as_bytes());
    } else {
        write_fragment(out, ext)?;
    }
    // Kind's lowercase wire names are fixed ASCII slugs.
    let slug = kind.slug();
    debug_assert!(slug.bytes().all(|b| b.is_ascii_lowercase()));
    out.extend_from_slice(br#"","kind":""#);
    out.extend_from_slice(slug.as_bytes());
    field(out, br#"","size":"#, size)?;
    field(out, br#","mtime":"#, mtime)?;
    if !offline && !cloud {
        out.extend_from_slice(br#","offline":false,"cloud":false"#);
    } else {
        field(out, br#","offline":"#, offline)?;
        field(out, br#","cloud":"#, cloud)?;
    }
    if let Some(p) = provider {
        field(out, br#","provider":"#, p)?;
    }
    if let Some(text) = snippet {
        out.extend_from_slice(br#","snippet":""#);
        write_fragment(out, text)?;
        out.push(b'"');
    }
    if let Some(edges) = snippet_edges {
        field(out, br#","snippet_edges":"#, edges)?;
    }
    if *ocr {
        out.extend_from_slice(br#","ocr":true"#);
    }
    Ok(())
}

// Pages contain up to 30 keyword or 20 semantic hits. Reserve for typical
// records and let the buffer grow for long paths and excerpts.
fn json_hits<T>(
    hits: &[T],
    write_fields: impl Fn(&mut Vec<u8>, &T) -> serde_json::Result<()>,
) -> serde_json::Result<Vec<u8>> {
    let mut out = Vec::with_capacity(128 + 320 * hits.len());
    out.extend_from_slice(br#"{"hits":["#);
    for (i, hit) in hits.iter().enumerate() {
        if i != 0 {
            out.push(b',');
        }
        out.push(b'{');
        write_fields(&mut out, hit)?;
        out.push(b'}');
    }
    out.push(b']');
    Ok(out)
}

fn finish_json(mut out: Vec<u8>, took_us: &u64) -> serde_json::Result<Vec<u8>> {
    field(&mut out, br#","took_us":"#, took_us)?;
    out.extend_from_slice(b"}\n");
    Ok(out)
}

fn search_line(response: &SearchResponse) -> serde_json::Result<Vec<u8>> {
    let SearchResponse {
        hits,
        total,
        kind_counts,
        result_counts: _,
        took_us,
    } = response;
    let mut out = json_hits(hits, file_fields)?;
    field(&mut out, br#","total":"#, total)?;
    field(&mut out, br#","kind_counts":"#, kind_counts)?;
    finish_json(out, took_us)
}

// CompactFormatter expects finite floats. Match serde_json's null
// representation for NaN and infinities without changing signed zero.
#[inline]
fn write_score(out: &mut Vec<u8>, value: f32) -> serde_json::Result<()> {
    use serde_json::ser::{CompactFormatter, Formatter};
    if value.is_finite() {
        CompactFormatter.write_f32(out, value)
    } else {
        CompactFormatter.write_null(out)
    }
    .map_err(serde::ser::Error::custom)
}

fn ask_line(response: &SemanticResponse) -> serde_json::Result<Vec<u8>> {
    let SemanticResponse {
        hits,
        indexed,
        took_us,
    } = response;
    let mut out = json_hits(hits, |out, hit| {
        let SemanticHit {
            file,
            score,
            evidence,
        } = hit;
        file_fields(out, file)?;
        out.extend_from_slice(br#","score":"#);
        write_score(out, *score)?;
        let SemanticEvidence { semantic, keyword } = evidence;
        out.extend_from_slice(br#","evidence":{"semantic":"#);
        write_score(out, *semantic)?;
        out.extend_from_slice(br#","keyword":"#);
        write_score(out, *keyword)?;
        out.push(b'}');
        Ok(())
    })?;
    field(&mut out, br#","indexed":"#, indexed)?;
    finish_json(out, took_us)
}

/// Publish only complete documents. A serialization error must never leave
/// a partial response in front of an Alfred error item.
fn write_line(bytes: &[u8]) -> Result<()> {
    std::io::stdout().lock().write_all(bytes)?;
    Ok(())
}

pub(super) fn print_search_json(response: &SearchResponse) -> Result<()> {
    write_line(&search_line(response)?)
}

pub(super) fn print_ask_json(response: &SemanticResponse) -> Result<()> {
    write_line(&ask_line(response)?)
}

fn write_subtitle(
    out: &mut Vec<u8>,
    file: &FileRecord,
    home: &str,
    snippet: Option<&str>,
    directory: Option<Range<usize>>,
) -> serde_json::Result<()> {
    if file.cloud {
        let name = file.provider.as_ref().map_or("iCloud", |p| p.name.as_str());
        out.extend_from_slice("☁ ".as_bytes());
        write_fragment(out, name)?;
        out.extend_from_slice(" · ".as_bytes());
    }
    if let Some(text) = snippet {
        write_fragment(out, text)?;
        out.extend_from_slice(" · ".as_bytes());
    }
    // Only shorten a whole leading home directory.
    match file.parent.strip_prefix(home) {
        Some(rest) if !home.is_empty() && (rest.is_empty() || rest.starts_with('/')) => {
            out.push(b'~');
            write_or_copy(out, rest, directory.map(|r| r.start + home.len()..r.end))
        }
        _ => write_or_copy(out, &file.parent, directory),
    }
}

fn alfred_line<'a>(
    hits: impl ExactSizeIterator<Item = (&'a FileRecord, Option<&'a str>)>,
    home: &str,
) -> serde_json::Result<Vec<u8>> {
    // Allow for the envelope and four copies of a typical path per result.
    let mut out = Vec::with_capacity(192 + 480 * hits.len());
    out.extend_from_slice(br#"{"items":["#);
    if hits.len() == 0 {
        // Match the key order of the original JSON object.
        #[derive(Serialize)]
        struct Hint {
            subtitle: &'static str,
            title: &'static str,
            valid: bool,
        }
        let (title, subtitle) = alfred_no_matches();
        serde_json::to_writer(
            &mut out,
            &Hint {
                subtitle,
                title,
                valid: false,
            },
        )?;
    } else {
        let home = home.trim_end_matches('/');
        // A raw HOME byte offset applies to the encoded directory only
        // if HOME itself needs no escaping.
        let plain_home = !home.bytes().any(needs_escape);
        for (i, (file, snippet)) in hits.enumerate() {
            if i != 0 {
                out.push(b',');
            }
            // Ranges exclude the quotes and survive buffer growth.
            out.extend_from_slice(br#"{"arg":""#);
            let start = out.len();
            let title = write_path(&mut out, &file.path, &file.name)?;
            let path = start..out.len();
            out.extend_from_slice(br#"","icon":{"path":""#);
            out.extend_from_within(path.clone());
            out.extend_from_slice(br#"","type":"fileicon"},"mods":{"cmd":{"arg":""#);
            out.extend_from_within(path.clone());
            out.extend_from_slice(br#"","subtitle":"Reveal in Finder"}},"quicklookurl":""#);
            out.extend_from_within(path);

            out.extend_from_slice(br#"","subtitle":""#);
            // Keep short directories on the fragment scanner to avoid
            // an extra comparison with the disk path.
            let directory = if file.parent.len() >= 2 * BLOCK_BYTES && plain_home {
                encoded_parent(file, start, title.as_ref())
            } else {
                None
            };
            write_subtitle(&mut out, file, home, snippet, directory)?;
            out.extend_from_slice(br#"","title":""#);
            write_or_copy(&mut out, &file.name, title)?;
            out.extend_from_slice(br#"","type":"file"}"#);
        }
    }
    // Keep the engine's order even if Alfred has learned a past selection.
    out.extend_from_slice(b"],\"skipknowledge\":true}\n");
    Ok(out)
}

pub(super) fn print_alfred<'a>(
    hits: impl ExactSizeIterator<Item = (&'a FileRecord, Option<&'a str>)>,
) -> Result<()> {
    let home = std::env::var("HOME").unwrap_or_default();
    write_line(&alfred_line(hits, &home)?)
}

#[cfg(test)]
mod tests;
