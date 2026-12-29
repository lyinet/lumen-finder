//! Machine-readable query responses for Raycast and Alfred.

use super::{alfred_no_matches, Result};
use lumen_core::{FileRecord, SearchResponse, SemanticHit, SemanticResponse};
use serde::Serialize;
use std::io::Write;
use std::ops::Range;

const BLOCK_BYTES: usize = 16;

#[inline]
fn needs_escape(b: u8) -> bool {
    (b < 0x20) | (b == b'"') | (b == b'\\')
}

#[inline]
fn block_needs_escape(block: &[u8; BLOCK_BYTES]) -> bool {
    // Use a non-short-circuit reduction so the compiler can check all lanes together.
    block.iter().fold(false, |any, &b| any | needs_escape(b))
}

/// Write the contents of a JSON string. The caller supplies the surrounding
/// quotes so several escaped fragments can form one subtitle or path.
#[inline]
fn write_fragment(out: &mut Vec<u8>, text: &str) -> serde_json::Result<()> {
    let bytes = text.as_bytes();
    // Two overlapping blocks cover a short string without a search for
    // the first escape. Serde handles the entire string if needed.
    if bytes.len() <= 2 * BLOCK_BYTES {
        let escaped = match (bytes.first_chunk(), bytes.last_chunk()) {
            (Some(first), Some(last)) => block_needs_escape(first) | block_needs_escape(last),
            _ => bytes.iter().copied().any(needs_escape),
        };
        if escaped {
            return serde_escape(out, text);
        }
    } else {
        let (blocks, tail) = bytes.as_chunks::<BLOCK_BYTES>();
        if let Some(i) = blocks.iter().position(block_needs_escape) {
            return write_escaped_region(out, text, i * BLOCK_BYTES);
        }
        // The last block overlaps bytes already checked by the forward scan.
        if !tail.is_empty() && bytes.last_chunk().is_some_and(block_needs_escape) {
            return write_escaped_region(out, text, bytes.len() - tail.len());
        }
    }
    out.extend_from_slice(bytes);
    Ok(())
}

// Trim the clean ends, then let Serde escape the remaining runs.
#[inline(never)]
fn write_escaped_region(
    out: &mut Vec<u8>,
    text: &str,
    clean_prefix: usize,
) -> serde_json::Result<()> {
    let (prefix, text) = text.split_at(text.floor_char_boundary(clean_prefix));
    out.extend_from_slice(prefix.as_bytes());

    let (_, blocks) = text.as_bytes().as_rchunks::<BLOCK_BYTES>();
    let clean_tail = blocks
        .iter()
        .rev()
        .take_while(|b| !block_needs_escape(b))
        .count()
        * BLOCK_BYTES;
    let (mut text, suffix) = text.split_at(text.ceil_char_boundary(text.len() - clean_tail));

    while let Some(Range { start, end }) = clean_gap(text) {
        serde_escape(out, &text[..start])?;
        out.extend_from_slice(&text.as_bytes()[start..end]);
        text = &text[end..];
    }
    serde_escape(out, text)?;
    out.extend_from_slice(suffix.as_bytes());
    Ok(())
}

// Look just past the first dirty block. Stop early on dense escapes, and
// only split a run when at least three clean blocks amortize another call.
fn clean_gap(text: &str) -> Option<Range<usize>> {
    let (blocks, _) = text.as_bytes().as_chunks::<BLOCK_BYTES>();
    let first = 1 + blocks
        .get(1..4)?
        .iter()
        .position(|b| !block_needs_escape(b))?;
    let clean = 1 + blocks[first + 1..]
        .iter()
        .take_while(|b| !block_needs_escape(b))
        .count();
    if clean < 3 {
        return None;
    }
    // Shrink the copied range so Serde receives whole UTF-8 characters on both sides.
    let start = text.ceil_char_boundary(first * BLOCK_BYTES);
    let end = text.floor_char_boundary((first + clean) * BLOCK_BYTES);
    Some(start..end)
}

// Keep Serde's exact escaping, suppressing only the outer quotes.
#[inline(never)]
fn serde_escape(out: &mut Vec<u8>, text: &str) -> serde_json::Result<()> {
    struct Fragment;
    impl serde_json::ser::Formatter for Fragment {
        fn begin_string<W: ?Sized + Write>(&mut self, _: &mut W) -> std::io::Result<()> {
            Ok(())
        }
        fn end_string<W: ?Sized + Write>(&mut self, _: &mut W) -> std::io::Result<()> {
            Ok(())
        }
    }
    text.serialize(&mut serde_json::Serializer::with_formatter(out, Fragment))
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

fn write_name(
    out: &mut Vec<u8>,
    name: &str,
    title: Option<Range<usize>>,
) -> serde_json::Result<()> {
    if let Some(range) = title {
        out.extend_from_within(range);
        Ok(())
    } else {
        write_fragment(out, name)
    }
}

// Keep the fixed key bytes out of Serde's string scanner. Values still use
// the core types' serialization, including float formatting and map order.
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
        ocr,
    } = file;
    field(out, br#""id":"#, id)?;
    out.extend_from_slice(br#","path":""#);
    let title = write_path(out, path, name)?;
    out.extend_from_slice(br#"","name":""#);
    write_name(out, name, title)?;
    out.extend_from_slice(br#"","parent":""#);
    write_fragment(out, parent)?;
    out.extend_from_slice(br#"","ext":""#);
    write_fragment(out, ext)?;
    field(out, br#"","kind":"#, kind)?;
    field(out, br#","size":"#, size)?;
    field(out, br#","mtime":"#, mtime)?;
    field(out, br#","offline":"#, offline)?;
    field(out, br#","cloud":"#, cloud)?;
    if let Some(p) = provider {
        field(out, br#","provider":"#, p)?;
    }
    if let Some(text) = snippet {
        out.extend_from_slice(br#","snippet":""#);
        write_fragment(out, text)?;
        out.push(b'"');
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
        took_us,
    } = response;
    let mut out = json_hits(hits, file_fields)?;
    field(&mut out, br#","total":"#, total)?;
    field(&mut out, br#","kind_counts":"#, kind_counts)?;
    finish_json(out, took_us)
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
        field(out, br#","score":"#, score)?;
        field(out, br#","evidence":"#, evidence)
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
            write_fragment(out, rest)
        }
        _ => write_fragment(out, &file.parent),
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
            write_subtitle(&mut out, file, home, snippet)?;
            out.extend_from_slice(br#"","title":""#);
            write_name(&mut out, &file.name, title)?;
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
